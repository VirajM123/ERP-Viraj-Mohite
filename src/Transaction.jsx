import React, { useState, useCallback, useEffect, useRef } from "react";
import SearchablePartySelect from "./components/SearchablePartySelect";
import PaymentAccountSelect from "./components/PaymentAccountSelect";
import { exportPaymentsToExcel, exportPaymentsToPdf } from "./utils/paymentListExport";
import { exportContraToExcel, exportContraToPdf } from "./utils/contraListExport";
import BankReconciliation from "./BankReconciliation";
import { secureFetch as apiFetch, usePermission } from "./SecuritySetup";
import "./Transaction.css";
import "./VoucherForms.css";
import "./TransactionStandard.css";
import { useERP } from "./context/ERPContext";
import { API_URL } from "./api/config";
import { businessDateIST } from "./utils/businessDate";
import { renderPdcDocketPrint } from "./utils/pdcDocketPrint";
import { useFormExitGuard } from "./components/UnsavedChangesDialog";
import { appAlert, appConfirm, appPrompt } from "./components/dialogService";
import { collectionStatus, docketStatus, exportVouchers, missingReceipts, voucherStatus } from "./utils/voucherListExport";
import { readAllVouchers, useVoucherList } from "./hooks/useVoucherList";
import {
  Plus,
  FileSpreadsheet,
  FileText,
  Printer,
  SlidersHorizontal,
  Search,
  CalendarDays,
  BookOpen,
  ReceiptText,
  CircleCheck,
  ArrowUpRight,
  ArrowDownLeft,
  TriangleAlert,
  Clock3,
  CircleX,
  Wallet,
  Eye,
  Pencil,
  Trash2,
  ChevronLeft,
  ChevronRight,
  ChevronDown,
  Save,
  Copy,
  MoreVertical,
  X,
  Building2,
  ArrowLeftRight,
  IndianRupee,
  RotateCcw,
} from "lucide-react";

// The caller knows whether the server accepted the entry, so it chooses the
// notice. The words of a message never decide it.
const showNotice = (type, title) => (message) => appAlert({ type, title, message: String(message || ""), confirmText: "OK" });
const alert = showNotice("warning", "Please check");
const alertDone = showNotice("success", "Successfully completed");
const alertFailed = showNotice("error", "Not completed");

const BOUNCEABLE = ["PRESENTED"];

const OFFLINE = {
  GET: "The server could not be reached. Check the connection and try again.",
  POST: "The server did not answer, so it is not known whether this entry was saved. It is still on the screen. Check the connection and press Save again: the same entry is not saved twice.",
  PUT: "The server did not answer, so it is not known whether this change was saved. Check the connection, then open the voucher again from the list before repeating the change.",
  DELETE: "The server did not answer, so it is not known whether this voucher was cancelled. Check the connection and refresh the list.",
};
// Every save and cancel below shows the server's answer itself, so a refused
// permission is reported once.
const secureFetch = async (url, options = {}) => {
  const method = String(options.method || "GET").toUpperCase();
  try {
    return await apiFetch(url, method === "GET" ? options : { ...options, callerShowsDenied: true });
  } catch (error) {
    if (error instanceof TypeError) throw Object.assign(new Error(OFFLINE[method] || OFFLINE.GET), { offline: true });
    throw error;
  }
};
const voucherLabel = (series, number) => [series, number].filter(Boolean).join("-");

// Identifies one voucher entry, so saving it twice cannot create two vouchers.
const newRequestKey = (prefix) => globalThis.crypto?.randomUUID?.() || `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2)}`;

const notifyReceiptCommitted = () => {
  window.dispatchEvent(new Event("erp:receipt-committed"));
  if (typeof BroadcastChannel === "function") {
    const channel = new BroadcastChannel("erp:receipt-committed");
    channel.postMessage(null);
    channel.close();
  }
};

const roundPaymentAmount = (value) => Math.round((Number(value) || 0) * 100) / 100;
const paymentItemBalance = (item) =>
  roundPaymentAmount(Number(item.amount || 0) - Number(item.previouslyAdjusted || 0) - (Number(item.newAdjusted) || 0));
const paymentVoucherLabel = (header) => [header.vSeries, header.vNo].filter(Boolean).join("-");
// Contra moves money From one cash/bank account (credit) To another (debit).
const noContraAccounts = { creditAccountCode: "", creditAccountName: "", debitAccountCode: "", debitAccountName: "" };
const contraPurposes = (type) => ({
  "CASH DEPOSIT": { from: "cash", to: "bank" },
  "CASH WITHDRAWAL": { from: "bank", to: "cash" },
  "BANK TRANSFER": { from: "bank", to: "bank" },
}[type] || { from: "source", to: "source" });
const isCashPayment = (header) => /^cash/i.test(String(header.bankCashGroup || header.bankCash || "").trim());
const createEmptyPaymentForm = () => ({
  vDate: businessDateIST(), vSeries: "", vNo: "", bankCash: "", bankCashName: "",
  partyCode: "", partyName: "", partyGroup: "", amount: "",
  adjustments: [
    { accountCode: "", accountName: "", amount: "", drCr: "Dr" },
    { accountCode: "", accountName: "", amount: "", drCr: "Cr" },
  ],
  chqNo: "", chqDate: "", clearingDate: "", narr: "", partyBankName: "", bankAccountNo: "",
});

// Selection windows of the Collection Voucher.
const BillSelectionModal = ({ isOpen, onClose, bills, onConfirm }) => {
  const [selectedBills, setSelectedBills] = useState([]);
  const [selectAll, setSelectAll] = useState(false);

  useEffect(() => {
    if (isOpen && bills) {
      const initialSelected = bills.filter(bill => bill.selected).map(bill => bill.id);
      setSelectedBills(initialSelected);
      setSelectAll(initialSelected.length === bills.length && bills.length > 0);
    }
  // Only when the window opens: a refresh behind it must not clear the ticks.
  }, [isOpen]);

  const handleSelectAll = () => {
    if (selectAll) {
      setSelectedBills([]);
      setSelectAll(false);
    } else {
      const allBillIds = bills.map(bill => bill.id);
      setSelectedBills(allBillIds);
      setSelectAll(true);
    }
  };

  const handleBillSelect = (billId) => {
    setSelectedBills(prev => {
      const newSelection = prev.includes(billId)
        ? prev.filter(id => id !== billId)
        : [...prev, billId];
      setSelectAll(newSelection.length === bills.length);
      return newSelection;
    });
  };

  const handleConfirm = () => {
    const updatedBills = bills.map(bill => ({
      ...bill,
      selected: selectedBills.includes(bill.id),
      collectionAmt: selectedBills.includes(bill.id) ? bill.balance : 0
    }));
    onConfirm(updatedBills);
    onClose();
  };

  if (!isOpen) return null;

  return (
    <div className="modal-overlay" onClick={onClose}>
      <div className="modal-container bill-selection-modal" onClick={(e) => e.stopPropagation()}>
        <div className="modal-header">
          <h3>Select Bills ({bills.length})</h3>
          <button className="modal-close-btn" onClick={onClose}>×</button>
        </div>

        <div className="modal-body">
          <div className="modal-toolbar">
            <button className="btn-select-all-modal" onClick={handleSelectAll}>
              {selectAll ? 'Deselect All' : 'Select All'}
            </button>
            <div className="modal-stats">
              <span>Selected: {selectedBills.length} / {bills.length} bills</span>
            </div>
          </div>

          <div className="modal-table-container">
            <table className="modal-bills-table">
              <thead>
                <tr>
                  <th style={{ width: '40px' }}>
                    <input
                      type="checkbox"
                      checked={selectAll}
                      onChange={handleSelectAll}
                    />
                  </th>
                  <th>Bill Series</th>
                  <th>Bill No</th>
                  <th>Bill Date</th>
                  <th>Party Code</th>
                  <th>Party Name</th>
                  <th style={{ textAlign: 'right' }}>Bill Amt</th>
                  <th style={{ textAlign: 'right' }}>Balance</th>
                </tr>
              </thead>
              <tbody>
                {bills.length === 0 ? (
                  <tr>
                    <td colSpan="8" className="no-data">No bills available</td>
                  </tr>
                ) : (
                  bills.map((bill) => (
                    <tr key={bill.id}>
                      <td className="text-center">
                        <input
                          type="checkbox"
                          checked={selectedBills.includes(bill.id)}
                          onChange={() => handleBillSelect(bill.id)}
                        />
                      </td>
                      <td>{bill.billSeries || "-"}</td>
                      <td>{bill.billNo || "-"}</td>
                      <td>{bill.billDate || "-"}</td>
                      <td>{bill.partyCode || "-"}</td>
                      <td>{bill.partyName || "-"}</td>
                      <td style={{ textAlign: 'right' }}>₹{Number(bill.billAmt || 0).toFixed(2)}</td>
                      <td style={{ textAlign: 'right' }}>₹{Number(bill.balance || 0).toFixed(2)}</td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </div>

        <div className="modal-footer">
          <button className="btn-modal-confirm" onClick={handleConfirm}>Confirm Selection</button>
          <button className="btn-modal-cancel" onClick={onClose}>Cancel</button>
        </div>
      </div>
    </div>
  );
};

const SalesmanSelectionModal = ({ isOpen, onClose, salesmen, onConfirm }) => {
  const [selectedSalesmen, setSelectedSalesmen] = useState([]);
  const [selectAll, setSelectAll] = useState(false);

  useEffect(() => {
    if (isOpen && salesmen) {
      const initialSelected = salesmen.filter(s => s.selected).map(s => s.code);
      setSelectedSalesmen(initialSelected);
      setSelectAll(initialSelected.length === salesmen.length && salesmen.length > 0);
    }
  // Only when the window opens: a refresh behind it must not clear the ticks.
  }, [isOpen]);

  const handleSelectAll = () => {
    if (selectAll) {
      setSelectedSalesmen([]);
      setSelectAll(false);
    } else {
      const allSalesmanCodes = salesmen.map(s => s.code);
      setSelectedSalesmen(allSalesmanCodes);
      setSelectAll(true);
    }
  };

  const handleSalesmanSelect = (salesmanCode) => {
    setSelectedSalesmen(prev => {
      const newSelection = prev.includes(salesmanCode)
        ? prev.filter(code => code !== salesmanCode)
        : [...prev, salesmanCode];
      setSelectAll(newSelection.length === salesmen.length);
      return newSelection;
    });
  };

  const handleConfirm = () => {
    const updatedSalesmen = salesmen.map(salesman => ({
      ...salesman,
      selected: selectedSalesmen.includes(salesman.code)
    }));
    onConfirm(updatedSalesmen);
    onClose();
  };

  if (!isOpen) return null;

  return (
    <div className="modal-overlay" onClick={onClose}>
      <div className="modal-container salesman-selection-modal" onClick={(e) => e.stopPropagation()}>
        <div className="modal-header">
          <h3>Select Salesmen</h3>
          <button className="modal-close-btn" onClick={onClose}>×</button>
        </div>

        <div className="modal-body">
          <div className="modal-toolbar">
            <button className="btn-select-all-modal" onClick={handleSelectAll}>
              {selectAll ? 'Deselect All' : 'Select All'}
            </button>
            <div className="modal-stats">
              <span>Selected: {selectedSalesmen.length} / {salesmen.length} salesmen</span>
            </div>
          </div>

          <div className="modal-table-container">
            <table className="modal-bills-table">
              <thead>
                <tr>
                  <th style={{ width: '40px' }}>
                    <input
                      type="checkbox"
                      checked={selectAll}
                      onChange={handleSelectAll}
                    />
                  </th>
                  <th>Salesman Name</th>
                  <th>Total Bills</th>
                  <th style={{ textAlign: 'right' }}>Total Amount</th>
                </tr>
              </thead>
              <tbody>
                {salesmen.length === 0 ? (
                  <tr>
                    <td colSpan="4" className="no-data">No salesmen with pending bills</td>
                  </tr>
                ) : (
                  salesmen.map((salesman) => (
                    <tr key={salesman.code}>
                      <td className="text-center">
                        <input
                          type="checkbox"
                          checked={selectedSalesmen.includes(salesman.code)}
                          onChange={() => handleSalesmanSelect(salesman.code)}
                        />
                      </td>
                      <td>{salesman.name}</td>
                      <td className="text-center">{salesman.bills.length}</td>
                      <td style={{ textAlign: 'right' }}>
                        ₹{salesman.bills.reduce((sum, b) => sum + (Number(b.balance) || 0), 0).toFixed(2)}
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </div>

        <div className="modal-footer">
          <button className="btn-modal-confirm" onClick={handleConfirm}>Confirm Selection</button>
          <button className="btn-modal-cancel" onClick={onClose}>Cancel</button>
        </div>
      </div>
    </div>
  );
};
const AreaSelectionModal = ({ isOpen, onClose, areas, onConfirm }) => {
  const [selectedAreas, setSelectedAreas] = useState([]);
  const [selectAll, setSelectAll] = useState(false);

  useEffect(() => {
    if (isOpen && areas) {
      const initialSelected = areas.filter(a => a.selected).map(a => a.code);
      setSelectedAreas(initialSelected);
      setSelectAll(initialSelected.length === areas.length && areas.length > 0);
    }
  // Only when the window opens: a refresh behind it must not clear the ticks.
  }, [isOpen]);

  const handleSelectAll = () => {
    if (selectAll) {
      setSelectedAreas([]);
      setSelectAll(false);
    } else {
      const allAreaCodes = areas.map(a => a.code);
      setSelectedAreas(allAreaCodes);
      setSelectAll(true);
    }
  };

  const handleAreaSelect = (areaCode) => {
    setSelectedAreas(prev => {
      const newSelection = prev.includes(areaCode)
        ? prev.filter(code => code !== areaCode)
        : [...prev, areaCode];
      setSelectAll(newSelection.length === areas.length);
      return newSelection;
    });
  };

  const handleConfirm = () => {
    const updatedAreas = areas.map(area => ({
      ...area,
      selected: selectedAreas.includes(area.code)
    }));
    onConfirm(updatedAreas);
    onClose();
  };

  if (!isOpen) return null;

  return (
    <div className="modal-overlay" onClick={onClose}>
      <div className="modal-container area-selection-modal" onClick={(e) => e.stopPropagation()}>
        <div className="modal-header">
          <h3>Select Areas</h3>
          <button className="modal-close-btn" onClick={onClose}>×</button>
        </div>

        <div className="modal-body">
          <div className="modal-toolbar">
            <button className="btn-select-all-modal" onClick={handleSelectAll}>
              {selectAll ? 'Deselect All' : 'Select All'}
            </button>
            <div className="modal-stats">
              <span>Selected: {selectedAreas.length} / {areas.length} areas</span>
            </div>
          </div>

          <div className="modal-table-container">
            <table className="modal-bills-table">
              <thead>
                <tr>
                  <th style={{ width: '40px' }}>
                    <input
                      type="checkbox"
                      checked={selectAll}
                      onChange={handleSelectAll}
                    />
                  </th>
                  <th>Area Name</th>
                  <th>Total Bills</th>
                  <th style={{ textAlign: 'right' }}>Total Amount</th>
                </tr>
              </thead>
              <tbody>
                {areas.length === 0 ? (
                  <tr>
                    <td colSpan="4" className="no-data">No areas with pending bills</td>
                  </tr>
                ) : (
                  areas.map((area) => (
                    <tr key={area.code}>
                      <td className="text-center">
                        <input
                          type="checkbox"
                          checked={selectedAreas.includes(area.code)}
                          onChange={() => handleAreaSelect(area.code)}
                        />
                      </td>
                      <td>{area.name}</td>
                      <td className="text-center">{area.bills.length}</td>
                      <td style={{ textAlign: 'right' }}>
                        ₹{area.bills.reduce((sum, b) => sum + (Number(b.balance) || 0), 0).toFixed(2)}
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </div>

        <div className="modal-footer">
          <button className="btn-modal-confirm" onClick={handleConfirm}>Confirm Selection</button>
          <button className="btn-modal-cancel" onClick={onClose}>Cancel</button>
        </div>
      </div>
    </div>
  );
};

const Transaction = ({
  salesInvoices = [],
  salesmen = [],
  areas = [],
  accounts = [],
  otherAccounts = [],
  customerBanks = [],
  activeTransaction,
  showReceiptForm,
  setShowReceiptForm,
  openFormFor,
  transactionFormMode,
  transactionEntryRequest,
  onTransactionEntryHandled,
  setActiveTransaction,
  setTransactionFormMode,
  autoVoucherNo = true,
  exitGuardRef,
}) => {
  const {
    dirty: transactionFormDirty,
    markDirty: markTransactionFormDirty,
    resetDirty: resetTransactionFormDirty,
    requestCancel: requestTransactionFormCancel,
    dialog: transactionFormExitDialog,
  } = useFormExitGuard();
  const [isFormReadOnly, setIsFormReadOnly] = useState(false);
  const [transactionSaveBusy, setTransactionSaveBusy] = useState(false);
  const transactionSaveInFlightRef = useRef(false);
  const activeTransactionRef = useRef(activeTransaction);
  activeTransactionRef.current = activeTransaction;
  const paginatedListRequestRef = useRef({
    Receipt: 0,
    "Cheque Bounce": 0,
    "PDC Docket": 0,
    Contra: 0,
    "Collection Voucher": 0,
  });
  const isActiveTransactionForm = transactionFormMode?.[activeTransaction] === true;
  const runTransactionSave = async (saveAction) => {
    if (isFormReadOnly || transactionSaveInFlightRef.current || typeof saveAction !== "function") return;
    transactionSaveInFlightRef.current = true;
    setTransactionSaveBusy(true);
    try {
      await saveAction();
    } finally {
      transactionSaveInFlightRef.current = false;
      setTransactionSaveBusy(false);
    }
  };
  const requestTransactionFormExit = (onDiscard) => {
    requestTransactionFormCancel(() => {
      resetTransactionFormDirty();
      onDiscard();
    }, { saving: transactionSaveBusy || transactionSaveInFlightRef.current });
  };
  // Excel and PDF copies hold every voucher of the applied search and filters.
  const [exportingList, setExportingList] = useState(false);
  const exportList = async (kind, path, filters, format) => {
    setExportingList(true);
    try {
      const vouchers = await readAllVouchers(path, { distributorId: localStorage.getItem("distributorId") || "", firmId: localStorage.getItem("firmId") || "", ...filters });
      if (!vouchers.length) return alert("There is nothing to export for the current search and filters.");
      await exportVouchers(kind, format, vouchers, businessDateIST(), localStorage.getItem("firmName") || "");
    } catch (error) {
      console.error(`${kind} export error:`, error);
      alertFailed(`The list could not be exported. ${error.message || "Please try again."}`);
    } finally {
      setExportingList(false);
    }
  };
  const exportButtons = (kind, path, filters, excelClass, pdfClass, iconSize = 15) => <>
    <button type="button" className={excelClass} disabled={exportingList} onClick={() => exportList(kind, path, filters, "excel")}>
      <FileSpreadsheet size={iconSize} /> {exportingList ? "Exporting..." : "Export Excel"}
    </button>
    <button type="button" className={pdfClass} disabled={exportingList} onClick={() => exportList(kind, path, filters, "pdf")}>
      <FileText size={iconSize} /> Export PDF
    </button>
  </>;
  // Lists show active vouchers unless cancelled ones are asked for.
  const statusFilter = (className, value, onChange) => (
    <div className={className}>
      <label>Status</label>
      <select value={value || ""} onChange={(event) => onChange("status", event.target.value)}>
        <option value="">Active</option>
        <option value="CANCELLED">Cancelled</option>
        <option value="ALL">Active and cancelled</option>
      </select>
    </div>
  );
  const statusBadge = (text) => <span className={`transaction-status-badge ${text === "Cancelled" ? "cancelled" : /^(Pending|Not|Partly)/.test(text) ? "pending" : "done"}`}>{text}</span>;
  // The version each open voucher was read at; an edit sends it back.
  const openedVersion = useRef("");
  const resetTransactionForm = (menu) => ({
    Receipt: resetReceiptForm, Payment: () => { setEditPaymentId(null); resetPaymentForm(); },
    "Journal Voucher": () => { setEditJournalId(null); resetJournalForm(); }, "Cheque Bounce": resetChequeBounceForm,
    "PDC Docket": resetPDCDocketForm, Contra: resetContraForm, "Collection Voucher": resetCollectionVoucherForm,
  }[menu]?.());
  // The Transactions menu asks here before it opens another screen.
  if (exitGuardRef) exitGuardRef.current = {
    unsaved: isActiveTransactionForm && !isFormReadOnly && (transactionFormDirty || transactionSaveBusy),
    leave: (open) => requestTransactionFormExit(() => {
      if (isActiveTransactionForm) resetTransactionForm(activeTransaction);
      setIsFormReadOnly(false);
      open();
    }),
  };
  useEffect(() => {
    resetTransactionFormDirty();
  }, [activeTransaction, isActiveTransactionForm, resetTransactionFormDirty]);

  const receiptPermission = usePermission("TRANSACTIONS", "RECEIPT");
  const paymentPermission = usePermission("TRANSACTIONS", "PAYMENT");
  const journalPermission = usePermission("TRANSACTIONS", "JOURNAL_VOUCHER");
  const chequeBouncePermission = usePermission("TRANSACTIONS", "CHEQUE_BOUNCE");
  const chequeVerificationPermission = usePermission("TRANSACTIONS", "BANK_RECONCILIATION");
  const pdcDocketPermission = usePermission("TRANSACTIONS", "PDC_DOCKET");           // NEW
const contraPermission = usePermission("TRANSACTIONS", "CONTRA");                 // NEW
const collectionVoucherPermission = usePermission("TRANSACTIONS", "COLLECTION_VOUCHER"); // NEW
const erpContext = useERP();

const { state, dispatch } = useERP();

  useEffect(() => {
    if (!isFormReadOnly) return undefined;
    const formRoot = document.querySelector(".transaction-page.is-form-read-only");
    if (!formRoot) return undefined;

    const lockControls = () => {
      formRoot
        .querySelectorAll("input, select, textarea, [contenteditable='true']")
        .forEach((control) => {
          if (!control.hasAttribute("data-project-view-lock")) {
            control.setAttribute("data-project-view-was-disabled", control.disabled ? "true" : "false");
            control.setAttribute("data-project-view-lock", "true");
          }
          if ("disabled" in control) control.disabled = true;
          control.setAttribute("contenteditable", "false");
        });
    };

    lockControls();
    const observer = new MutationObserver(lockControls);
    observer.observe(formRoot, { childList: true, subtree: true });

    return () => {
      observer.disconnect();
      formRoot.querySelectorAll("[data-project-view-lock]").forEach((control) => {
        if ("disabled" in control && control.getAttribute("data-project-view-was-disabled") !== "true") {
          control.disabled = false;
        }
        control.removeAttribute("data-project-view-lock");
        control.removeAttribute("data-project-view-was-disabled");
      });
    };
  }, [isFormReadOnly, activeTransaction, transactionFormMode]);
  /* =========================================================
   AUTO VOUCHER NUMBER COMMON HELPERS
========================================================= */

  const cleanVoucherNumber = (value) =>
    String(value ?? "").replace(
      /[^0-9]/g,
      ""
    );

  const requireVoucherNumber = (
    value,
    voucherName
  ) => {
    const voucherNumber =
      cleanVoucherNumber(value);

    if (!voucherNumber) {
      alert(
        autoVoucherNo === true
          ? `${voucherName} number could not be generated.`
          : `Please enter ${voucherName} number.`
      );

      return null;
    }

    return voucherNumber;
  };

  const openTransactionList = (menu) => {
    resetTransactionFormDirty();
    setIsFormReadOnly(false);
    setActiveTransaction(menu);
    setTransactionFormMode((prev) => ({
      ...(prev || {}),
      [menu]: false
    }));
  };
  const [openingReceiptBills, setOpeningReceiptBills] = useState([]);
  const [openingBillsError, setOpeningBillsError] = useState('');
  const [openingBillsReady, setOpeningBillsReady] = useState(false);
  const loadOpeningBills = useCallback(async () => {
    if (activeTransaction !== 'Receipt') return;
    try {
      const response = await secureFetch(API_URL + '/transaction/receipt/opening-bills');
      const result = await response.json();
      if (!response.ok || !result.success) throw new Error(result.message || 'Opening balances could not be loaded.');
      setOpeningReceiptBills(result.data || []);
      setOpeningBillsError('');
      setOpeningBillsReady(true);
    } catch (error) { setOpeningBillsError(error.message); }
  }, [activeTransaction]);
  useEffect(() => {
    const receiptFormIsOpen =
      activeTransaction === "Receipt" &&
      transactionFormMode?.["Receipt"] === true;

    if (receiptFormIsOpen) {
      loadOpeningBills();
    }
  }, [
    activeTransaction,
    loadOpeningBills,
    transactionFormMode?.["Receipt"],
  ]);
  const [pendingBillsApi, setPendingBillsApi] =
    useState([]);
  const [receiptSalesBills, setReceiptSalesBills] = useState([]);
  const [receiptBillsStatus, setReceiptBillsStatus] = useState("loading");
  const [receiptBillsVersion, setReceiptBillsVersion] = useState(0);
  const [receiptCustomers, setReceiptCustomers] = useState([]);
  // True once the operator allocates bills by hand or opens a saved receipt:
  // those allocations are then kept when the amount changes.
  const receiptAllocationKept = useRef(false);
  const receiptPartyQuestion = useRef(false);
  // const [salesmanBills, setSalesmanBills] = useState([]);
  //  const [areaBills, setAreaBills] = useState([]);
  const openTransactionEntry = (menu, { readOnly = false } = {}) => {
    setIsFormReadOnly(readOnly);
    setActiveTransaction(menu);

    if (menu === "Contra") {
      setEditContraId(null);

      setContraFormData({
        transactionDate: businessDateIST(),

        tranVNo: "",

        transactionType: "CASH DEPOSIT",

        amount: "",
        narration: "",
        ...noContraAccounts
      });
    }

    if (menu === "Collection Voucher") {
      setEditCollectionVoucherId(null);

      setCollectionVoucherFormData({
        collectionDate: businessDateIST(),

        colVNo: "",

        narration: "",

        collectionType: "Bill wise"
      });

      setBillItems([]);
      setTotalCollectionAmount(0);
      setTotalCashCollection(0);
      setTotalChequeCollection(0);
      setTotalBills(0);
    }
    // A new entry starts empty, whatever was open before it.
    if (menu === "Receipt" || menu === "PDC Docket") resetTransactionForm(menu);

if (menu === "Payment") {
  setEditPaymentId(null);
  paymentIdempotencyKey.current =
    globalThis.crypto?.randomUUID?.() || `payment-${Date.now()}-${Math.random().toString(36).slice(2)}`;
  resetPaymentForm();
}

if (
  menu === "Journal Voucher" ||
  menu === "Journal"
) {
  setEditJournalId(null);
  journalIdempotencyKey.current = globalThis.crypto?.randomUUID?.() || `journal-${Date.now()}-${Math.random().toString(36).slice(2)}`;
  resetJournalForm();
}

    setTransactionFormMode((previous) => ({
      ...previous,
      [menu]: true
    }));
  };





  const [billItems, setBillItems] = useState([]);

  useEffect(() => {
    const distributorId = localStorage.getItem("distributorId");
    const firmId = localStorage.getItem("firmId");

    if (!distributorId || !firmId) {
      return;
    }

    let cancelled = false;
    const receiptFormIsOpen =
      activeTransaction === "Receipt" &&
      transactionFormMode?.["Receipt"] === true;
    const pdcDocketFormIsOpen =
      activeTransaction === "PDC Docket" &&
      transactionFormMode?.["PDC Docket"] === true;

    if (receiptFormIsOpen) {
      setReceiptBillsStatus("loading");
      Promise.all([
        secureFetch(`${API_URL}/transaction/receipt/sales-bills`).then(async response => {
          const result = await response.json();
          if (!response.ok || !result.success) throw new Error(result.message || "Unable to load invoices.");
          return result.data || [];
        }),
        secureFetch(`${API_URL}/transaction/receipt/parties`).then(async (response) => (response.ok ? (await response.json()).data || [] : [])).catch(() => []),
      ]).then(async ([invoices, customers]) => {
        // A server from before this update sends no settled amounts.
        if (invoices.some((invoice) => invoice.settledAmount === undefined) && !(await loadReceipts(() => !cancelled))) throw new Error("Unable to load saved receipts.");
        if (!cancelled) setReceiptCustomers(customers);
        if (!cancelled) { setReceiptSalesBills(invoices); setReceiptBillsStatus("ready"); }
      }).catch(error => {
        console.error("Receipt outstanding bills load error:", error);
        if (!cancelled) setReceiptBillsStatus("error");
      });
    }

    if (pdcDocketFormIsOpen) {
      loadPDCDockets(() => !cancelled);
    }

    return () => {
      cancelled = true;
    };
  }, [
    activeTransaction,
    transactionFormMode?.["Receipt"],
    transactionFormMode?.["PDC Docket"],
    receiptBillsVersion,
  ]);
  // =========================
  // MODAL STATES FOR COLLECTION VOUCHER
  // =========================
  const [showBillSelectionModal, setShowBillSelectionModal] = useState(false);
  const [showSalesmanSelectionModal, setShowSalesmanSelectionModal] = useState(false);
  const [showAreaSelectionModal, setShowAreaSelectionModal] = useState(false);
  const [currentSelectionType, setCurrentSelectionType] = useState("");
  const [pdcDocketItems, setPDCDocketItems] = useState([]);
  const [pdcDocketBanks, setPDCDocketBanks] = useState([]);
  const [pdcDocketBanksStatus, setPDCDocketBanksStatus] = useState("idle");
  const [pdcDocketChequesStatus, setPDCDocketChequesStatus] = useState("idle");
  const [pdcDocketChequesMessage, setPDCDocketChequesMessage] = useState("");
  const pdcChequeLoadTimerRef = useRef(null);
  const pdcChequeLoadControllerRef = useRef(null);
  const pdcChequeLoadRequestRef = useRef(0);
  const pdcSaveInFlight = useRef(false);
  const pdcRequestKey = useRef(newRequestKey("pdc-docket"));
  const contraRequestKey = useRef(newRequestKey("contra-voucher"));
  const collectionRequestKey = useRef(newRequestKey("collection-voucher"));
  const pdcActionInFlight = useRef(false);
  const [pdcSaving, setPdcSaving] = useState(false);
  const [pdcActionPending, setPdcActionPending] = useState(false);
  const [pdcPrintPreview, setPdcPrintPreview] = useState(null);
  const [pdcPrintReady, setPdcPrintReady] = useState(false);
  const pdcPrintDialog = useRef(null);
  const pdcPrintFrame = useRef(null);
  const pdcPrintRequest = useRef(null);
  const pdcDocketClearingDateRef = useRef("");
  useEffect(() => {
    if (activeTransaction !== "PDC Docket" || transactionFormMode?.["PDC Docket"] !== true) return undefined;
    const controller = new AbortController();
    setPDCDocketBanks([]);
    setPDCDocketBanksStatus("loading");
    secureFetch(`${API_URL}/pdc-docket/bank-accounts`, { signal: controller.signal, cache: "no-store" })
      .then(async (response) => {
        const result = await response.json();
        if (!response.ok || !result.success || !Array.isArray(result.banks)) throw new Error(result.message || "Unable to load house banks.");
        if (!controller.signal.aborted) {
          setPDCDocketBanks(result.banks);
          setPDCDocketBanksStatus("ready");
        }
      })
      .catch((error) => {
        if (error.name !== "AbortError" && !controller.signal.aborted) {
          console.error("PDC Docket bank lookup error:", error);
          setPDCDocketBanksStatus("error");
        }
      });
    return () => controller.abort();
  }, [activeTransaction, transactionFormMode?.["PDC Docket"]]);

  const cancelPDCDocketChequeLoad = () => {
    pdcChequeLoadRequestRef.current += 1;
    if (pdcChequeLoadTimerRef.current) {
      window.clearTimeout(pdcChequeLoadTimerRef.current);
      pdcChequeLoadTimerRef.current = null;
    }
    pdcChequeLoadControllerRef.current?.abort();
    pdcChequeLoadControllerRef.current = null;
  };
  // =========================
  // RECEIPT STATES
  // =========================
  const [receiptFiltersVisible, setReceiptFiltersVisible] =
    useState(false);
  const createDefaultReceiptListFilters = () => ({
    fromDate: "",
    toDate: "",
    receiptType: "",
    party: "",
  });

  const [receiptDraftFilters, setReceiptDraftFilters] =
    useState(() =>
      createDefaultReceiptListFilters()
    );

  const [receiptAppliedFilters, setReceiptAppliedFilters] =
    useState(() =>
      createDefaultReceiptListFilters()
    );
  // const [showReceiptForm, setShowReceiptForm] = useState(false);
  /* =========================================================
   RECEIPT LIST SEARCH AND PAGINATION
   ========================================================= */

  const [receiptListSearch, setReceiptListSearch] =
    useState("");

  const [receiptListCurrentPage, setReceiptListCurrentPage] =
    useState(1);

  const [receiptListRowsPerPage, setReceiptListRowsPerPage] =
    useState(10);
  /* =========================================================
 RECEIPT LIST BACKEND PAGINATION STATES
 ========================================================= */

  const [
    receiptListTotalPages,
    setReceiptListTotalPages,
  ] = useState(1);

  const [
    receiptListTotalRecords,
    setReceiptListTotalRecords,
  ] = useState(0);

  const [
    receiptListStartRecord,
    setReceiptListStartRecord,
  ] = useState(0);

  const [
    receiptListEndRecord,
    setReceiptListEndRecord,
  ] = useState(0);

  const [
    receiptListLoading,
    setReceiptListLoading,
  ] = useState(false);

  /*
   * This value is sent to the backend after
   * the user stops typing.
   */
  const [
    receiptListSearchDebounced,
    setReceiptListSearchDebounced,
  ] = useState("");
  /* =========================================================
 RECEIPT LIST FILTER HANDLERS
 Keep these inside Transaction component,
 but outside every other function
 ========================================================= */

  const handleReceiptDraftFilterChange = (
    field,
    value
  ) => {
    setReceiptDraftFilters((previous) => ({
      ...previous,
      [field]: value,
    }));
  };

  const applyReceiptListFilters = () => {
    const nextFilters = {
      ...receiptDraftFilters,
    };

    setReceiptAppliedFilters(
      nextFilters
    );

    setReceiptListCurrentPage(1);
  };

  const clearReceiptListFilters = () => {
    const clearedFilters =
      createDefaultReceiptListFilters();

    setReceiptDraftFilters(
      clearedFilters
    );

    setReceiptAppliedFilters(
      clearedFilters
    );

    setReceiptListSearch("");
    setReceiptListSearchDebounced("");
    setReceiptListCurrentPage(1);
  };
  const [editReceiptId, setEditReceiptId] = useState(null);
  const receiptIdempotencyKey = useRef(
    globalThis.crypto?.randomUUID?.() || `receipt-${Date.now()}-${Math.random().toString(36).slice(2)}`
  );
  const [partySuggestions, setPartySuggestions] = useState([]);
  const [partySearchActive, setPartySearchActive] = useState(false);
  const [partyNotFound, setPartyNotFound] = useState(false);
  const [activePartySuggestionIndex, setActivePartySuggestionIndex] =
    useState(-1);
  const [receiptFormData, setReceiptFormData] =
    useState({
      receiptDate:
        new Date()
          .toISOString()
          .split("T")[0],

      rno:
        autoVoucherNo === true
          ? (state.receipts || []).length + 1
          : "",

      receiptSeries: "",
      billSeries: "",
      billNo: "",

      salesman: "",
      salesmanId: "",
      salesmanName: "",

      partyId: "",
      partyName: "",

      narration: "",

      /*
       * Our Bank/Cash account
       */
      bankCash: "",
      receiptMode: "",
      paymentMode: "",

      loadNo: "",

      receiptAmount: "",

      chequeNo: "",
      chequeDate: "",

      rloadNo: "",

      /*
       * Customer cheque bank
       */
      drawerBankId: "",
      drawerBank: "",
      drawerBankName: "",

      micr: "",

      pdcType:
        "LOCAL BANK",

      companyId: "",
      firmId: "",
      distributorId: ""
    });
  useEffect(() => {
    const receiptFormIsOpen =
      activeTransaction === "Receipt" &&
      transactionFormMode?.["Receipt"] === true;

    if (
      !receiptFormIsOpen ||
      editReceiptId
    ) {
      return;
    }

    setReceiptFormData(
      (previous) => ({
        ...previous,

        rno:
          autoVoucherNo === true
            ? String(
              (state.receipts || [])
                .length + 1
            )
            : previous.rno,
      })
    );
  }, [
    activeTransaction,
    transactionFormMode?.["Receipt"],
    editReceiptId,
    autoVoucherNo,
    state.receipts?.length,
  ]);
  const [receiptItems, setReceiptItems] = useState([]);
  const [receiptSeriesList, setReceiptSeriesList] = useState({ options: [], suggested: "" });
  useEffect(() => {
    if (activeTransaction !== "Receipt" || transactionFormMode?.["Receipt"] !== true || editReceiptId) return undefined;
    let cancelled = false;
    secureFetch(`${API_URL}/transaction/receipt/series`)
      .then(async (response) => {
        const result = await response.json();
        if (!response.ok || result.success === false) throw new Error(result.message || "Unable to load receipt series.");
        if (cancelled) return;
        setReceiptSeriesList({ options: result.data || [], suggested: result.suggested || "" });
        setReceiptFormData((previous) => ({ ...previous, receiptSeries: previous.receiptSeries || result.suggested || "" }));
      })
      .catch((error) => console.error("Receipt series error:", error));
    return () => { cancelled = true; };
  }, [activeTransaction, transactionFormMode?.["Receipt"], editReceiptId]);
  // Receipts can also be saved from a Collection Voucher, which needs the same
  // banks, salesmen and receipt series as the Receipt form.
  const [collectionLookups, setCollectionLookups] = useState({ customerBanks: [], otherAccounts: [], salesmen: [] });
  useEffect(() => {
    if (activeTransaction !== "Collection Voucher" || transactionFormMode?.["Collection Voucher"] !== true) return undefined;
    let cancelled = false;
    const load = async (path) => {
      const response = await secureFetch(`${API_URL}${path}`, { cache: "no-store" });
      const result = await response.json();
      if (!response.ok || result.success === false) throw new Error(result.message || "Unable to load receipt details.");
      return result;
    };
    Promise.all([load("/receipt/lookups"), load("/transaction/receipt/series")])
      .then(([lookups, series]) => {
        if (cancelled) return;
        setCollectionLookups({ customerBanks: lookups.customerBanks || [], otherAccounts: lookups.otherAccounts || [], salesmen: lookups.salesmen || [] });
        setReceiptSeriesList({ options: series.data || [], suggested: series.suggested || "" });
      })
      .catch((error) => console.error("Collection receipt details error:", error));
    return () => { cancelled = true; };
  }, [activeTransaction, transactionFormMode?.["Collection Voucher"]]);
  const receiptNumberSeries = String(receiptFormData.receiptSeries || "").trim();
  // Shows the number the server will give this financial year and series. The
  // server still assigns the number when the receipt is saved.
  useEffect(() => {
    if (activeTransaction !== "Receipt" || transactionFormMode?.["Receipt"] !== true ||
      editReceiptId || autoVoucherNo !== true || !receiptFormData.receiptDate) return undefined;
    let stale = false;
    const timer = setTimeout(async () => {
      try {
        const params = new URLSearchParams({ receiptDate: receiptFormData.receiptDate, series: receiptNumberSeries });
        const response = await secureFetch(`${API_URL}/receipt/next-no?${params}`);
        const result = await response.json();
        if (!stale && response.ok && result.success) {
          setReceiptFormData((previous) => ({ ...previous, rno: String(result.nextReceiptNo) }));
        }
      } catch {
        // The number shown so far stays; saving is not affected.
      }
    }, 200);
    return () => { stale = true; clearTimeout(timer); };
  }, [
    activeTransaction,
    transactionFormMode?.["Receipt"],
    editReceiptId,
    autoVoucherNo,
    state.receipts?.length,
    receiptFormData.receiptDate,
    receiptNumberSeries,
  ]);
  const [receiptSummary, setReceiptSummary] = useState({
    totalAdjusted: 0,
    balanceAmount: 0,
    totalDiscount: 0
  });

  // =========================
  // PAYMENT STATES
  // =========================
  // const [showPaymentForm, setShowPaymentForm] = useState(false);
  /* =========================================================
   PAYMENT LIST STATES
   ========================================================= */

  const createDefaultPaymentListFilters = () => ({
    fromDate: "",
    toDate: "",
    party: "",
    paymentType: "",
  });

  const [paymentListSearch, setPaymentListSearch] =
    useState("");

  const [
    paymentListCurrentPage,
    setPaymentListCurrentPage,
  ] = useState(1);

  const [
    paymentListRowsPerPage,
    setPaymentListRowsPerPage,
  ] = useState(10);

  const [
    paymentFiltersVisible,
    setPaymentFiltersVisible,
  ] = useState(false);

  const [
    paymentDraftFilters,
    setPaymentDraftFilters,
  ] = useState(() =>
    createDefaultPaymentListFilters()
  );

  const [
    paymentAppliedFilters,
    setPaymentAppliedFilters,
  ] = useState(() =>
    createDefaultPaymentListFilters()
  );

  const handlePaymentDraftFilterChange = (
    field,
    value
  ) => {
    setPaymentDraftFilters((previous) => ({
      ...previous,
      [field]: value,
    }));
  };

  const applyPaymentListFilters = () => {
    setPaymentAppliedFilters({
      ...paymentDraftFilters,
    });

    setPaymentListCurrentPage(1);
  };

  const clearPaymentListFilters = () => {
    const clearedFilters =
      createDefaultPaymentListFilters();

    setPaymentDraftFilters(clearedFilters);
    setPaymentAppliedFilters(clearedFilters);
    setPaymentListSearch("");
    setPaymentListCurrentPage(1);
  };
  const [editPaymentId, setEditPaymentId] = useState(null);
  const paymentIdempotencyKey = useRef(
    globalThis.crypto?.randomUUID?.() || `payment-${Date.now()}-${Math.random().toString(36).slice(2)}`
  );
  const [paymentFormData, setPaymentFormData] = useState(createEmptyPaymentForm);
  const [paymentSeriesOptions, setPaymentSeriesOptions] = useState([]);
  const [paymentEntryKey, setPaymentEntryKey] = useState(0);
  useEffect(() => {
    if (activeTransaction !== "Payment" || !transactionFormMode?.["Payment"]) return;
    let cancelled = false;
    secureFetch(`${API_URL}/transaction/payment/series`)
      .then(async (response) => {
        const result = await response.json();
        if (!response.ok || result.success === false) throw new Error(result.message || "Unable to load payment series.");
        if (!cancelled) setPaymentSeriesOptions(result.data || []);
      })
      .catch((error) => console.error("Payment series error:", error));
    return () => { cancelled = true; };
  }, [activeTransaction, transactionFormMode?.["Payment"]]);
  useEffect(() => {
    const paymentFormIsOpen =
      activeTransaction === "Payment" &&
      transactionFormMode?.["Payment"];

    if (!paymentFormIsOpen) {
      return;
    }

    if (editPaymentId || autoVoucherNo !== true || !paymentFormData.vDate) return;
    let cancelled = false;
    const params = new URLSearchParams({ vDate: paymentFormData.vDate, vSeries: paymentFormData.vSeries });
    secureFetch(`${API_URL}/transaction/payment/next-no?${params}`)
      .then(async (response) => {
        const result = await response.json();
        if (!response.ok || result.success === false) throw new Error(result.message || "Unable to generate payment number.");
        if (!cancelled) setPaymentFormData((previous) => ({ ...previous, vNo: String(result.nextNo || "") }));
      })
      .catch((error) => console.error("Payment next-number error:", error));
    return () => { cancelled = true; };
  }, [
    activeTransaction,
    transactionFormMode?.["Payment"],
    autoVoucherNo,
    state.payments?.length,
    editPaymentId,
    paymentFormData.vDate,
    paymentFormData.vSeries,
    paymentEntryKey,
  ]);
  const [paymentItems, setPaymentItems] = useState([]);
  // status: idle | loading | ready | error
  const [paymentBills, setPaymentBills] = useState({ status: "idle", message: "" });
  const paymentBillsRequest = useRef(0);

  // =========================
  // JOURNAL STATES
  // =========================
  // const [showJournalForm, setShowJournalForm] = useState(false);
  /* =========================================================
   JOURNAL VOUCHER LIST STATES
   ========================================================= */

  const createDefaultJournalListFilters = () => ({
    fromDate: "",
    toDate: "",
    voucherNo: "",
    narration: "",
    balanceStatus: "",
  });

  const [
    journalListSearch,
    setJournalListSearch,
  ] = useState("");

  const [
    journalListCurrentPage,
    setJournalListCurrentPage,
  ] = useState(1);

  const [
    journalListRowsPerPage,
    setJournalListRowsPerPage,
  ] = useState(10);

  const [
    journalFiltersVisible,
    setJournalFiltersVisible,
  ] = useState(false);

  const [
    journalDraftFilters,
    setJournalDraftFilters,
  ] = useState(() =>
    createDefaultJournalListFilters()
  );

  const [
    journalAppliedFilters,
    setJournalAppliedFilters,
  ] = useState(() =>
    createDefaultJournalListFilters()
  );

  const handleJournalDraftFilterChange = (
    field,
    value
  ) => {
    setJournalDraftFilters((previous) => ({
      ...previous,
      [field]: value,
    }));
  };

  const applyJournalListFilters = () => {
    setJournalAppliedFilters({
      ...journalDraftFilters,
    });

    setJournalListCurrentPage(1);
  };

  const clearJournalListFilters = () => {
    const clearedFilters =
      createDefaultJournalListFilters();

    setJournalDraftFilters(clearedFilters);
    setJournalAppliedFilters(clearedFilters);
    setJournalListSearch("");
    setJournalListCurrentPage(1);
  };
  const [editJournalId, setEditJournalId] = useState(null);
  const journalIdempotencyKey = useRef(globalThis.crypto?.randomUUID?.() || `journal-${Date.now()}-${Math.random().toString(36).slice(2)}`);
  const [activeAccountRow, setActiveAccountRow] = useState(null);
  const [journalFormData, setJournalFormData] = useState({
    vDate: businessDateIST(),
    vNo:
      autoVoucherNo === true
        ? (state.journals?.length || 0) + 1
        : "",
    narr: "",
    isGst: "N"
  });
  useEffect(() => {
    const journalFormIsOpen =
      activeTransaction ===
      "Journal Voucher" &&
      transactionFormMode?.[
      "Journal Voucher"
      ];

    if (!journalFormIsOpen) {
      return;
    }

    if (editJournalId || autoVoucherNo !== true) return;
    let cancelled = false;
    secureFetch(`${API_URL}/p0/journal-voucher/next-no`).then(async (response) => {
      const result = await response.json();
      if (!response.ok || result.success === false) throw new Error(result.message || "Unable to generate Journal Voucher number.");
      if (!cancelled) setJournalFormData((previous) => ({ ...previous, vNo: String(result.nextNo || "") }));
    }).catch((error) => console.error("Journal next-number error:", error));
    return () => { cancelled = true; };
  }, [
    activeTransaction,
    transactionFormMode?.[
    "Journal Voucher"
    ],
    autoVoucherNo,
    state.journals?.length,
    editJournalId,
  ]);
  const [journalItems, setJournalItems] = useState([{
    id: Date.now(),
    seqNo: 1,
    accountCode: "",
    accountName: "",
    drAmount: 0,
    crAmount: 0
  }]);
  const [journalSummary, setJournalSummary] = useState({
    totalDr: 0,
    totalCr: 0,
    difference: 0,
    totalEntries: 0
  });

  // =========================
  // CHEQUE BOUNCE STATES
  // =========================
  // const [showChequeBounceForm, setShowChequeBounceForm] = useState(false);

  const [currentSeries, setCurrentSeries] = useState(
    localStorage.getItem("chequeBounceSeries") || ""
  );
  const [editChequeBounceId, setEditChequeBounceId] = useState(null);

 useEffect(() => {
  const chequeBounceFormIsOpen =
    activeTransaction ===
      "Cheque Bounce" &&
    transactionFormMode?.[
      "Cheque Bounce"
    ];

  if (
    !chequeBounceFormIsOpen ||
    editChequeBounceId
  ) {
    return;
  }

  const savedSeries = String(
    currentSeries ||
    localStorage.getItem(
      "chequeBounceSeries"
    ) ||
    ""
  )
    .trim()
    .toUpperCase();

  if (autoVoucherNo !== true) {
    setChequeBounceFormData(
      (previous) => ({
        ...previous,
        trnNo: "",
        chqBounceNo: "",
        isAutoGenerated: false,
      })
    );

    return;
  }

  if (!savedSeries) {
    return;
  }

  loadNextChequeBounceNo(
    savedSeries
  );
}, [
  activeTransaction,
  transactionFormMode?.[
    "Cheque Bounce"
  ],
  editChequeBounceId,
  currentSeries,
  autoVoucherNo,
]);
  /* =========================================================
   CHEQUE BOUNCE LIST STATES
   ========================================================= */

  const [chequeBounceListSearch, setChequeBounceListSearch] =
    useState("");

  const [
    chequeBounceListCurrentPage,
    setChequeBounceListCurrentPage,
  ] = useState(1);

  const [
    chequeBounceListRowsPerPage,
    setChequeBounceListRowsPerPage,
  ] = useState(10);
  /* =========================================================
   CHEQUE BOUNCE BACKEND PAGINATION STATES
   ========================================================= */

  const [
    chequeBounceListTotalPages,
    setChequeBounceListTotalPages,
  ] = useState(1);

  const [
    chequeBounceListTotalRecords,
    setChequeBounceListTotalRecords,
  ] = useState(0);

  const [
    chequeBounceListStartRecord,
    setChequeBounceListStartRecord,
  ] = useState(0);

  const [
    chequeBounceListEndRecord,
    setChequeBounceListEndRecord,
  ] = useState(0);

  const [
    chequeBounceListLoading,
    setChequeBounceListLoading,
  ] = useState(false);

  const [
    chequeBounceListSearchDebounced,
    setChequeBounceListSearchDebounced,
  ] = useState("");

  const [
    chequeBounceFiltersVisible,
    setChequeBounceFiltersVisible,
  ] = useState(false);

  const createDefaultChequeBounceFilters = () => ({
    fromDate: "",
    toDate: "",
    party: "",
    bank: "",
    chequeNo: "",
    status: "",
  });

  const [
    chequeBounceDraftFilters,
    setChequeBounceDraftFilters,
  ] = useState(() =>
    createDefaultChequeBounceFilters()
  );

  const [
    chequeBounceAppliedFilters,
    setChequeBounceAppliedFilters,
  ] = useState(() =>
    createDefaultChequeBounceFilters()
  );
  const handleChequeBounceDraftFilterChange = (
    field,
    value
  ) => {
    setChequeBounceDraftFilters(
      (previous) => ({
        ...previous,
        [field]: value,
      })
    );
  };

  const applyChequeBounceFilters = () => {
    setChequeBounceAppliedFilters({
      ...chequeBounceDraftFilters,
    });

    setChequeBounceListCurrentPage(1);
  };

  const clearChequeBounceFilters = () => {
    const clearedFilters =
      createDefaultChequeBounceFilters();

    setChequeBounceDraftFilters(
      clearedFilters
    );

    setChequeBounceAppliedFilters(
      clearedFilters
    );

    setChequeBounceListSearch("");
    setChequeBounceListSearchDebounced("");
    setChequeBounceListCurrentPage(1);
  };


  const [chequeBounceFormData, setChequeBounceFormData] = useState({
    chqBounceDate: businessDateIST(),

    trnSeries: "",
    trnNo: "",

    chqBounceNo: "",
    isAutoGenerated: false,

    narration: "",
    partyName: "",
    chqBounceCharges: "0.00",
    chequeNo: "",
    chequeDate: "",
    chequeAmt: "",
    clearingDate: "",
    receiptNo: "",
    bankName: "",
    totalAmt: ""
  });

  // =========================
  // PDC DOCKET STATES
  // =========================
  // const [showPDCDocketForm, setShowPDCDocketForm] = useState(false);
  /* =========================================================
   PDC DOCKET LIST STATES
   ========================================================= */

  const createDefaultPDCDocketListFilters = () => ({
    fromDepositDate: "",
    toDepositDate: "",
    houseBank: "",
    pdcType: "",
    docketNo: "",
    status: "",
  });

  const [pdcDocketListSearch, setPDCDocketListSearch] =
    useState("");

  const [
    pdcDocketListCurrentPage,
    setPDCDocketListCurrentPage,
  ] = useState(1);

  const [
    pdcDocketListRowsPerPage,
    setPDCDocketListRowsPerPage,
  ] = useState(10);
  /* =========================================================
   PDC DOCKET BACKEND PAGINATION STATES
   ========================================================= */

  const [
    pdcDocketListTotalPages,
    setPDCDocketListTotalPages,
  ] = useState(1);

  const [
    pdcDocketListTotalRecords,
    setPDCDocketListTotalRecords,
  ] = useState(0);

  const [
    pdcDocketListStartRecord,
    setPDCDocketListStartRecord,
  ] = useState(0);

  const [
    pdcDocketListEndRecord,
    setPDCDocketListEndRecord,
  ] = useState(0);

  const [
    pdcDocketListLoading,
    setPDCDocketListLoading,
  ] = useState(false);

  const [
    pdcDocketListSearchDebounced,
    setPDCDocketListSearchDebounced,
  ] = useState("");

  const [
    pdcDocketFiltersVisible,
    setPDCDocketFiltersVisible,
  ] = useState(false);

  const [
    pdcDocketDraftFilters,
    setPDCDocketDraftFilters,
  ] = useState(() =>
    createDefaultPDCDocketListFilters()
  );

  const [
    pdcDocketAppliedFilters,
    setPDCDocketAppliedFilters,
  ] = useState(() =>
    createDefaultPDCDocketListFilters()
  );

  const handlePDCDocketDraftFilterChange = (
    field,
    value
  ) => {
    setPDCDocketDraftFilters((previous) => ({
      ...previous,
      [field]: value,
    }));
  };

  const applyPDCDocketListFilters = () => {
    setPDCDocketAppliedFilters({
      ...pdcDocketDraftFilters,
    });

    setPDCDocketListCurrentPage(1);
  };

  const clearPDCDocketListFilters = () => {
    const clearedFilters =
      createDefaultPDCDocketListFilters();

    setPDCDocketDraftFilters(
      clearedFilters
    );

    setPDCDocketAppliedFilters(
      clearedFilters
    );

    setPDCDocketListSearch("");

    setPDCDocketListSearchDebounced(
      ""
    );

    setPDCDocketListCurrentPage(
      1
    );
  };
  const [editPDCDocketId, setEditPDCDocketId] = useState(null);
  const [pdcDocketFormData, setPDCDocketFormData] =
    useState({
      depositDate:
        new Date()
          .toISOString()
          .split("T")[0],

      docSeries: "PDC",

 docVNo:
  autoVoucherNo === true
    ? (state.pdcDockets?.length || 0) +
      1
    : "",

      fromDate:
        new Date()
          .toISOString()
          .split("T")[0],

      toDate:
        new Date()
          .toISOString()
          .split("T")[0],

      houseBank: "",
      bankName: "",
      houseBankId: "",
      houseBankName: "",

      narration: "",
      clearingType: "SAME BANK",
      clearingDate: "",
      totalAmount: "0.00",
      totalCheques: "0"
    });
    useEffect(() => {
  const pdcFormIsOpen =
    activeTransaction ===
      "PDC Docket" &&
    transactionFormMode?.[
      "PDC Docket"
    ];

  if (
    !pdcFormIsOpen ||
    editPDCDocketId
  ) {
    return;
  }

  setPDCDocketFormData(
    (previous) => ({
      ...previous,

      docVNo:
        autoVoucherNo === true
          ? String(
              (state.pdcDockets?.length ||
                0) + 1
            )
          : previous.docVNo,
    })
  );
}, [
  activeTransaction,
  transactionFormMode?.[
    "PDC Docket"
  ],
  editPDCDocketId,
  autoVoucherNo,
  state.pdcDockets?.length,
]);
  // Shows the number the server will give; it is assigned when saving.
  useEffect(() => {
    if (activeTransaction !== "PDC Docket" || !transactionFormMode?.["PDC Docket"] || editPDCDocketId || autoVoucherNo !== true) return undefined;
    let cancelled = false;
    secureFetch(`${API_URL}/transaction/pdc-docket-next-no?${new URLSearchParams({ docSeries: String(pdcDocketFormData.docSeries || "PDC").trim().toUpperCase() })}`)
      .then(async (response) => {
        const result = await response.json();
        if (!response.ok || result.success === false) throw new Error(result.message || "Unable to load the PDC docket number.");
        if (!cancelled) setPDCDocketFormData((previous) => ({ ...previous, docVNo: String(result.nextNo) }));
      })
      .catch((error) => console.error("PDC next-number error:", error));
    return () => { cancelled = true; };
  }, [activeTransaction, transactionFormMode?.["PDC Docket"], editPDCDocketId, autoVoucherNo, state.pdcDockets?.length, pdcDocketFormData.docSeries]);

  // =========================
  // CONTRA STATES
  // =========================
  // const [showContraForm, setShowContraForm] = useState(false);

  /* =========================================================
   CONTRA LIST STATES
   ========================================================= */

  const createDefaultContraListFilters = () => ({
    fromDate: "",
    toDate: "",
    transactionType: "",
    voucherNo: "",
    narration: "",
    status: "",
  });

  const [contraListSearch, setContraListSearch] =
    useState("");

  const [
    contraListCurrentPage,
    setContraListCurrentPage,
  ] = useState(1);

  const [
    contraListRowsPerPage,
    setContraListRowsPerPage,
  ] = useState(10);

  /* =========================
     BACKEND PAGINATION STATES
  ========================= */

  const [
    contraListTotalPages,
    setContraListTotalPages,
  ] = useState(1);

  const [
    contraListTotalRecords,
    setContraListTotalRecords,
  ] = useState(0);

  const [
    contraListStartRecord,
    setContraListStartRecord,
  ] = useState(0);

  const [
    contraListEndRecord,
    setContraListEndRecord,
  ] = useState(0);

  const [
    contraListLoading,
    setContraListLoading,
  ] = useState(false);

  const [
    contraListSearchDebounced,
    setContraListSearchDebounced,
  ] = useState("");

  const [
    contraFiltersVisible,
    setContraFiltersVisible,
  ] = useState(false);

  const [
    contraDraftFilters,
    setContraDraftFilters,
  ] = useState(() =>
    createDefaultContraListFilters()
  );

  const [
    contraAppliedFilters,
    setContraAppliedFilters,
  ] = useState(() =>
    createDefaultContraListFilters()
  );

  const handleContraDraftFilterChange = (
    field,
    value
  ) => {
    setContraDraftFilters((previous) => ({
      ...previous,
      [field]: value,
    }));
  };

  const applyContraListFilters = () => {
    setContraAppliedFilters({
      ...contraDraftFilters,
    });

    setContraListCurrentPage(1);
  };
  const clearContraListFilters = () => {
    const clearedFilters =
      createDefaultContraListFilters();

    setContraDraftFilters(
      clearedFilters
    );

    setContraAppliedFilters(
      clearedFilters
    );

    setContraListSearch("");

    setContraListSearchDebounced(
      ""
    );

    setContraListCurrentPage(
      1
    );
  };
  const [editContraId, setEditContraId] = useState(null);
  const [contraFormData, setContraFormData] = useState({
    transactionDate: businessDateIST(),
    tranVNo: "",
    transactionType: "CASH DEPOSIT",
    amount: "",
    narration: "",
    ...noContraAccounts
  });

  useEffect(() => {
    const contraFormIsOpen =
      activeTransaction === "Contra" &&
      transactionFormMode?.["Contra"];

    if (
      !contraFormIsOpen ||
      editContraId
    ) {
      return;
    }

    // Automatic numbering off: the number typed by the user is kept.
    if (autoVoucherNo !== true) {
      return;
    }

    if (
      String(
        contraFormData.tranVNo || ""
      ).trim()
    ) {
      return;
    }

    loadNextContraNo();
  }, [
    activeTransaction,
    transactionFormMode?.["Contra"],
    editContraId,
    autoVoucherNo,
    contraFormData.tranVNo,
  ]);

  // =========================
  // COLLECTION VOUCHER STATES
  // =========================

  /* =========================================================
   COLLECTION VOUCHER LIST STATES
   ========================================================= */

  const createDefaultCollectionVoucherFilters = () => ({
    fromDate: "",
    toDate: "",
    collectionType: "",
    voucherNo: "",
    minimumAmount: "",
    status: "",
  });

  const [
    collectionVoucherSearch,
    setCollectionVoucherSearch,
  ] = useState("");

  const [
    collectionVoucherCurrentPage,
    setCollectionVoucherCurrentPage,
  ] = useState(1);

  const [
    collectionVoucherRowsPerPage,
    setCollectionVoucherRowsPerPage,
  ] = useState(10);

  /* =========================================================
   COLLECTION VOUCHER BACKEND PAGINATION STATES
   ========================================================= */

  const [
    collectionVoucherTotalPages,
    setCollectionVoucherTotalPages,
  ] = useState(1);

  const [
    collectionVoucherTotalRecords,
    setCollectionVoucherTotalRecords,
  ] = useState(0);

  const [
    collectionVoucherStartRecord,
    setCollectionVoucherStartRecord,
  ] = useState(0);

  const [
    collectionVoucherEndRecord,
    setCollectionVoucherEndRecord,
  ] = useState(0);

  const [
    collectionVoucherListLoading,
    setCollectionVoucherListLoading,
  ] = useState(false);

  const [
    collectionVoucherSearchDebounced,
    setCollectionVoucherSearchDebounced,
  ] = useState("");
  const [
    collectionVoucherFiltersVisible,
    setCollectionVoucherFiltersVisible,
  ] = useState(false);

  const [
    collectionVoucherDraftFilters,
    setCollectionVoucherDraftFilters,
  ] = useState(() =>
    createDefaultCollectionVoucherFilters()
  );

  const [
    collectionVoucherAppliedFilters,
    setCollectionVoucherAppliedFilters,
  ] = useState(() =>
    createDefaultCollectionVoucherFilters()
  );

  const handleCollectionVoucherFilterChange = (
    field,
    value
  ) => {
    setCollectionVoucherDraftFilters(
      (previous) => ({
        ...previous,
        [field]: value,
      })
    );
  };

  const applyCollectionVoucherFilters = () => {
    setCollectionVoucherAppliedFilters({
      ...collectionVoucherDraftFilters,
    });

    setCollectionVoucherCurrentPage(1);
  };

  const clearCollectionVoucherFilters = () => {
    const clearedFilters =
      createDefaultCollectionVoucherFilters();

    setCollectionVoucherDraftFilters(
      clearedFilters
    );

    setCollectionVoucherAppliedFilters(
      clearedFilters
    );

    setCollectionVoucherSearch("");

    setCollectionVoucherSearchDebounced(
      ""
    );

    setCollectionVoucherCurrentPage(
      1
    );
  };
  // const [showCollectionVoucherForm, setShowCollectionVoucherForm] = useState(false);
  const [editCollectionVoucherId, setEditCollectionVoucherId] = useState(null);
  const [collectionVoucherFormData, setCollectionVoucherFormData] = useState({
    collectionDate: businessDateIST(),
    colVNo: "",
    narration: "",
    collectionType: "Bill wise"
  });
  const [collectionSalesInvoices, setCollectionSalesInvoices] = useState(null);
  const [collectionBillsLoading, setCollectionBillsLoading] = useState(false);
  useEffect(() => {
    const collectionVoucherFormIsOpen =
      activeTransaction ===
      "Collection Voucher" &&
      transactionFormMode?.[
      "Collection Voucher"
      ];

    if (
      !collectionVoucherFormIsOpen ||
      editCollectionVoucherId
    ) {
      return;
    }

    // Automatic numbering off: the number typed by the user is kept.
    if (autoVoucherNo !== true) {
      return;
    }

    /*
     * Auto Voucher No ON:
     * Generate only when the field is empty.
     */
    if (
      String(
        collectionVoucherFormData.colVNo ||
        ""
      ).trim()
    ) {
      return;
    }

    loadNextCollectionVoucherNo();
  }, [
    activeTransaction,
    transactionFormMode?.[
    "Collection Voucher"
    ],
    editCollectionVoucherId,
    autoVoucherNo,
    collectionVoucherFormData.colVNo,
  ]);
  const [showCollectionReceiptModal, setShowCollectionReceiptModal] = useState(false);
  const [collectionReceiptBillId, setCollectionReceiptBillId] = useState(null);
  const [totalCollectionAmount, setTotalCollectionAmount] = useState(0);
  const [totalCashCollection, setTotalCashCollection] = useState(0);
  const [totalChequeCollection, setTotalChequeCollection] = useState(0);
  const [totalBills, setTotalBills] = useState(0);

  // =========================
  // DUMMY DATA FOR COLLECTION VOUCHER MODALS
  // =========================
  // Replace the entire getCollectionPendingBills function
  const getCollectionPendingBills = () => {
    const invoices = collectionSalesInvoices ?? salesInvoices;
    if (!Array.isArray(invoices) || invoices.length === 0) {
      return [];
    }

    const normalizeValue = (value) =>
      String(value ?? "").trim().toLowerCase();

    const resolveSalesman = (...values) => {
      const rawValue = values.find(
        (value) =>
          value !== undefined &&
          value !== null &&
          String(value).trim() !== ""
      );

      if (!rawValue) {
        return {
          code: "",
          name: ""
        };
      }

      const normalizedRawValue = normalizeValue(rawValue);

      const matchedSalesman = (salesmen || []).find((salesman) => {
        const salesmanCode =
          salesman.salesmanCode ||
          salesman.code ||
          salesman.SalesmanCode ||
          salesman.smCode ||
          "";

        const salesmanName =
          salesman.salesmanName ||
          salesman.name ||
          salesman.SalesmanName ||
          salesman.smName ||
          "";

        return (
          normalizeValue(salesmanCode) === normalizedRawValue ||
          normalizeValue(salesmanName) === normalizedRawValue
        );
      });

      return {
        code:
          matchedSalesman?.salesmanCode ||
          matchedSalesman?.code ||
          matchedSalesman?.SalesmanCode ||
          matchedSalesman?.smCode ||
          String(rawValue).trim(),

        name:
          matchedSalesman?.salesmanName ||
          matchedSalesman?.name ||
          matchedSalesman?.SalesmanName ||
          matchedSalesman?.smName ||
          String(rawValue).trim()
      };
    };

    const resolveArea = (...values) => {
      const rawValue = values.find(
        (value) =>
          value !== undefined &&
          value !== null &&
          String(value).trim() !== ""
      );

      if (!rawValue) {
        return {
          code: "",
          name: ""
        };
      }

      const normalizedRawValue = normalizeValue(rawValue);


      const matchedArea = (areas || []).find((area) => {
        const areaCode =
          area.areaCode ||
          area.code ||
          area.AreaCode ||
          area.routeCode ||
          "";

        const areaName =
          area.areaName ||
          area.name ||
          area.AreaName ||
          area.routeName ||
          "";

        return (
          normalizeValue(areaCode) === normalizedRawValue ||
          normalizeValue(areaName) === normalizedRawValue
        );
      });

      return {
        code:
          matchedArea?.areaCode ||
          matchedArea?.code ||
          matchedArea?.AreaCode ||
          matchedArea?.routeCode ||
          String(rawValue).trim(),

        name:
          matchedArea?.areaName ||
          matchedArea?.name ||
          matchedArea?.AreaName ||
          matchedArea?.routeName ||
          String(rawValue).trim()
      };
    };

    return invoices
      .map((invoice, index) => {
        const header =
          invoice.header ||
          invoice.Header ||
          {};

        const summary =
          invoice.summary ||
          invoice.Summary ||
          {};

        const salesmanDetails = resolveSalesman(
          invoice.salesmanName,
          invoice.salesManName,
          invoice.salesman,
          invoice.salesMan,
          invoice.salesmanCode,
          invoice.salesManCode,
          invoice.SalesmanName,
          invoice.SalesmanCode,

          header.salesmanName,
          header.salesManName,
          header.salesman,
          header.salesMan,
          header.salesmanCode,
          header.salesManCode,
          header.SalesmanName,
          header.SalesmanCode
        );

        const areaDetails = resolveArea(
          invoice.areaName,
          invoice.area,
          invoice.areaCode,
          invoice.routeName,
          invoice.route,
          invoice.routeCode,
          invoice.AreaName,
          invoice.AreaCode,

          header.areaName,
          header.area,
          header.areaCode,
          header.routeName,
          header.route,
          header.routeCode,
          header.AreaName,
          header.AreaCode
        );

        const billSeries = pickValue(
          invoice.billSeries,
          invoice.BillSeries,
          invoice.trnSeries,
          invoice.TrnSeries,

          header.billSeries,
          header.BillSeries,
          header.trnSeries,
          header.TrnSeries,
          header.series
        );

        const billNo = pickValue(
          invoice.billNo,
          invoice.billNumber,
          invoice.BillNo,
          invoice.trnNo,
          invoice.TrnNo,

          header.billNo,
          header.billNumber,
          header.BillNo,
          header.trnNo,
          header.TrnNo
        );

        const billAmount =
          Number(
            pickValue(
              invoice.NetAmount,
              invoice.netAmount,
              invoice.BillAmount,
              invoice.billAmount,
              invoice.amount,
              invoice.grandTotal,

              summary.NetAmount,
              summary.netAmount,
              summary.net,
              summary.grandTotal,
              summary.totalAmount
            )
          ) || 0;

        const hasPersistedPendingAmount =
          invoice.pendingAmount !== undefined &&
          invoice.pendingAmount !== null &&
          Number.isFinite(Number(invoice.pendingAmount));
        const balance = hasPersistedPendingAmount
          ? Math.max(Number(invoice.pendingAmount), 0)
          : Math.max(billAmount - getReceiptAdjustedAmount(billSeries, billNo), 0);
        const oldCollection = Math.max(billAmount - balance, 0);

        return {
          id:
            invoice._id ||
            invoice.id ||
            `${billSeries}-${billNo}-${index}`,

          billSeries: billSeries || "",
          billNo: billNo || "",

          billDate:
            pickValue(
              invoice.billDate,
              invoice.BillDate,
              invoice.date,
              invoice.trnDate,

              header.billDate,
              header.BillDate,
              header.date,
              header.trnDate
            ) || "",

          partyCode:
            pickValue(
              invoice.partyCode,
              invoice.PartyCode,
              invoice.accountCode,

              header.partyCode,
              header.PartyCode,
              header.accountCode
            ) || "",

          partyName:
            pickValue(
              invoice.partyName,
              invoice.PartyName,
              invoice.party,
              invoice.customerName,
              invoice.accountName,

              header.partyName,
              header.PartyName,
              header.party,
              header.customerName,
              header.accountName
            ) || "",

          billAmt: billAmount,
          oldCollection,
          balance,

          salesmanCode: salesmanDetails.code,
          salesmanName: salesmanDetails.name,

          areaCode: areaDetails.code,
          areaName: areaDetails.name,

          selected: false,
          collectionAmt: 0,
          discount: 0,
          recSeries: "",
          recVNo: ""
        };
      })
      .filter(
        (bill) =>
          String(bill.billNo || "").trim() &&
          Number(bill.balance || 0) > 0
      );
  };
  const getUniqueSalesmen = () => {
    const bills = getCollectionPendingBills();
    const salesmanMap = new Map();

    bills.forEach((bill) => {
      const salesmanCode = String(
        bill.salesmanCode || ""
      ).trim();

      const salesmanName = String(
        bill.salesmanName || ""
      ).trim();

      /*
       * Do not create an UNKNOWN salesman group.
       * Bills without a salesman will not appear in
       * Salesman-wise selection.
       */
      if (!salesmanCode && !salesmanName) {
        return;
      }

      const key = clean(
        salesmanCode || salesmanName
      );

      if (!salesmanMap.has(key)) {
        salesmanMap.set(key, {
          code: salesmanCode || salesmanName,
          name: salesmanName || salesmanCode,
          selected: false,
          bills: []
        });
      }

      salesmanMap.get(key).bills.push(bill);
    });

    return Array.from(salesmanMap.values())
      .filter(
        (salesman) =>
          salesman.name &&
          salesman.bills.length > 0
      )
      .sort((first, second) =>
        first.name.localeCompare(second.name)
      );
  };
  const getUniqueAreas = () => {
    const bills = getCollectionPendingBills();
    const areaMap = new Map();

    bills.forEach((bill) => {
      const areaCode = String(
        bill.areaCode || ""
      ).trim();

      const areaName = String(
        bill.areaName || ""
      ).trim();

      /*
       * Do not create an UNKNOWN area group.
       * Bills without an area will not appear in
       * Area-wise selection.
       */
      if (!areaCode && !areaName) {
        return;
      }

      const key = clean(
        areaCode || areaName
      );

      if (!areaMap.has(key)) {
        areaMap.set(key, {
          code: areaCode || areaName,
          name: areaName || areaCode,
          selected: false,
          bills: []
        });
      }

      areaMap.get(key).bills.push(bill);
    });

    return Array.from(areaMap.values())
      .filter(
        (area) =>
          area.name &&
          area.bills.length > 0
      )
      .sort((first, second) =>
        first.name.localeCompare(second.name)
      );
  };



  // =========================
  // MODAL COMPONENTS
  // =========================
  // =========================
  // HELPER DATA
  // =========================
  const clean = (v) => String(v ?? "").trim().toLowerCase();

  const pickValue = (...values) => {
    for (const v of values) {
      if (v !== undefined && v !== null && String(v).trim() !== "") return v;
    }
    return "";
  };

  const getReceiptAdjustedAmount = (billSeries, billNo) => {
    if (!state.receipts || state.receipts.length === 0) return 0;

    return state.receipts.reduce((sum, receipt) => {
      // Get items from receipt - could be receiptBills or items
      const receiptItems = receipt.receiptBills || receipt.items || [];

      const matchedItems = receiptItems.filter(i =>
        !i.openingTransactionId &&
        clean(i.trnSeries) === clean(billSeries) &&
        clean(i.trnNo) === clean(billNo)
      );

      const adjustedSum = matchedItems.reduce((s, i) => {
        if (i.legacyOverAllocation === true) return s + Number(i.appliedAmount || 0);
        return s + Number(i.nowAdjust || 0) + Number(i.discAmt ?? i.discAmount ?? 0);
      }, 0);

      return sum + adjustedSum;
    }, 0);
  };
  const receiptBillRows = (receiptSalesBills || [])
    .map((invoice, index) => {
      const header = invoice.header || {};
      const summary = invoice.summary || {};

      const billSeries = pickValue(
        invoice.billSeries,
        invoice.BillSeries,
        invoice.trnSeries,
        header.billSeries,
        header.BillSeries,
        header.trnSeries,
        header.series
      );

      const billNo = pickValue(
        invoice.billNo,
        invoice.billNumber,
        invoice.BillNo,
        invoice.trnNo,
        header.billNo,
        header.billNumber,
        header.BillNo,
        header.trnNo
      );

      const amount =
        Number(
          pickValue(
            invoice.amount,
            invoice.NetAmount,
            invoice.BillAmount,
            invoice.netAmount,
            invoice.billAmount,
            invoice.grandTotal,
            summary.net,
            summary.netAmount,
            summary.grandTotal,
            summary.totalAmount
          )
        ) || 0;

      const adjusted = invoice.settledAmount === undefined ? getReceiptAdjustedAmount(billSeries, billNo) : Number(invoice.settledAmount) || 0;
      const balance = roundPaymentAmount(Math.max(amount - adjusted, 0));

      return {
        id: invoice.id || index + 1,
        partyCode: String(pickValue(invoice.PartyCode, invoice.partyCode, invoice.AccountCode)).trim(),
        billSeries,
        billNo,
        trnNo: billNo,
        trnDate: pickValue(
          invoice.billDate,
          invoice.BillDate,
          invoice.date,
          invoice.trnDate,
          header.billDate,
          header.date,
          header.trnDate
        ),
        amount,
        adjusted,
        balance,

        party: pickValue(
          invoice.partyName,
          invoice.PartyName,
          invoice.party,
          invoice.Party,
          invoice.customerName,
          invoice.CustomerName,
          invoice.accountName,
          invoice.AccountName,
          invoice.acName,
          invoice.AcName,

          header.partyName,
          header.PartyName,
          header.party,
          header.Party,
          header.customerName,
          header.CustomerName,
          header.accountName,
          header.AccountName,
          header.acName,
          header.AcName
        ),

        salesman: pickValue(
          invoice.salesman,
          invoice.SalesmanName,
          invoice.SalesmanCode,
          invoice.salesmanName,
          invoice.salesmanCode,
          header.salesman,
          header.salesmanName,
          header.salesmanCode
        ),

        areaCode: pickValue(
          invoice.AreaCode,
          invoice.areaCode,
          invoice.area,
          invoice.areaName,
          header.areaCode,
          header.area,
          header.areaName
        ),

        areaName: pickValue(
          invoice.AreaName,
          invoice.areaName,
          invoice.area,
          invoice.areaCode,
          header.areaName,
          header.area,
          header.areaCode
        ),

        salesmanCode: pickValue(
          invoice.SalesmanCode,
          invoice.salesmanCode,
          invoice.salesman,
          invoice.salesmanName,
          header.salesmanCode,
          header.salesman,
          header.salesmanName
        ),

        salesmanName: pickValue(
          invoice.SalesmanName,
          invoice.salesmanName,
          invoice.salesman,
          invoice.salesmanCode,
          header.salesmanName,
          header.salesman,
          header.salesmanCode
        )
      };
    })
    .filter((bill) => bill.billNo);
  const regularPendingBills = receiptBillRows.filter((bill) => bill.balance > 0);

  // Two customers can share a name, so a bill belongs to a customer by code.
  const isBillOfParty = (bill, { code, name }) => bill.partyCode && code
    ? clean(bill.partyCode) === clean(code) : clean(bill.party) === clean(name);

  const pendingBills = [...regularPendingBills, ...openingReceiptBills];

  // =========================
  // COLLECTION VOUCHER MODAL FUNCTIONS
  // =========================
  const openSelectionModal = async (type) => {
    setCurrentSelectionType(type);

    if (collectionSalesInvoices === null) {
      setCollectionBillsLoading(true);
      try {
        const distributorId = localStorage.getItem("distributorId") || "";
        const firmId = localStorage.getItem("firmId") || "";
        const readPage = async (page) => {
          const query = new URLSearchParams({
            distributorId,
            firmId,
            page: String(page),
            limit: "100",
            salesEntryType: "BILLING",
            includeReceiptBalances: "1",
          });
          const response = await secureFetch(`${API_URL}/sales/list?${query.toString()}`);
          const result = await response.json();
          if (!response.ok || result.success === false) throw new Error(result.message || "Unable to load pending bills.");
          return { sales: Array.isArray(result.sales) ? result.sales : [], pages: Number(result.pagination?.totalPages) || 1 };
        };
        const first = await readPage(1);
        const invoices = [...first.sales];
        // Five pages at a time, kept in order.
        for (let page = 2; page <= first.pages; page += 5) {
          const batch = await Promise.all(Array.from({ length: Math.min(5, first.pages - page + 1) }, (_, index) => readPage(page + index)));
          batch.forEach(({ sales }) => invoices.push(...sales));
        }
        setCollectionSalesInvoices(invoices);
      } catch (error) {
        console.error("Collection bill load error:", error);
        alertFailed(error.message || "Unable to load pending bills.");
        setCollectionBillsLoading(false);
        return;
      }
      setCollectionBillsLoading(false);
    }

    if (type === "Bill wise") {
      // Load ALL bills for Bill wise selection
      setShowBillSelectionModal(true);
    } else if (type === "Salesman wise") {
      const salesmenData = getUniqueSalesmen();
      console.log("SALESMEN DATA =", salesmenData);
      setShowSalesmanSelectionModal(true);
    } else if (type === "Area wise") {
      const areasData = getUniqueAreas();
      console.log("AREAS DATA =", areasData);
      setShowAreaSelectionModal(true);
    }
  };

  const closeSelectionModal = () => {
    setShowBillSelectionModal(false);
    setShowSalesmanSelectionModal(false);
    setShowAreaSelectionModal(false);
    setCurrentSelectionType("");
  };
  const allCollectionBillsSelected =
    billItems.length > 0 && billItems.every((item) => item.selected);

  const updateBillItem = (id, field, value) => {
    setBillItems((previous) =>
      previous.map((item) => item.id === id ? { ...item, [field]: value } : item)
    );
  };

  useEffect(() => {
    if (transactionEntryRequest?.menu) {
      if (transactionEntryRequest.menu === "Cheque Bounce") resetChequeBounceForm();
      openTransactionEntry(transactionEntryRequest.menu);
      onTransactionEntryHandled?.();
    }
  }, [transactionEntryRequest]);

  // An edit shows every bill as it stands without this receipt, with the saved
  // allocations and discounts on it, and the customer's other open bills below.
  const [receiptEdit, setReceiptEdit] = useState(null);
  const [receiptListSummary, setReceiptListSummary] = useState({});
  const receiptRowOf = (bill, index) => ({
    id: `${bill.billSeries || "NO-SERIES"}-${bill.billNo}-${index}`, srNo: index + 1, openingTransactionId: bill.openingTransactionId,
    trnSeries: bill.billSeries || "", trnNo: bill.billNo || "", trnDate: bill.trnDate || "", amount: Number(bill.amount) || 0, adjustAmt: Number(bill.adjusted) || 0,
    balanceAmt: roundPaymentAmount(Math.max((Number(bill.amount) || 0) - (Number(bill.adjusted) || 0), 0)), nowAdjust: 0, discount: 0, discAmount: 0, remark: "",
  });
  useEffect(() => {
    if (!receiptEdit || receiptBillsStatus !== "ready" || !openingBillsReady) return;
    const isSame = (item, bill) => item.openingTransactionId || bill.openingTransactionId
      ? String(item.openingTransactionId || "") === String(bill.openingTransactionId || "")
      : clean(item.trnSeries) === clean(bill.billSeries) && clean(item.trnNo) === clean(bill.billNo) && (!item.trnDate || !bill.trnDate || item.trnDate === bill.trnDate);
    const saved = receiptEdit.items.map((item) => {
      const bill = (item.openingTransactionId ? openingReceiptBills : receiptBillRows).find((row) => isSame(item, row));
      if (!bill) return item;
      const own = roundPaymentAmount((Number(item.nowAdjust) || 0) + (Number(item.discAmount) || 0)), amount = Number(bill.amount) || item.amount;
      const adjustAmt = Math.max(roundPaymentAmount((Number(bill.adjusted) || 0) - own), 0);
      return { ...item, amount, adjustAmt, balanceAmt: Math.max(roundPaymentAmount(amount - adjustAmt - own), 0) };
    });
    const others = receiptEdit.settlement || isFormReadOnly ? [] : pendingBills.filter((bill) => isBillOfParty(bill, receiptEdit.party) && !receiptEdit.items.some((item) => isSame(item, bill)));
    const rows = [...saved, ...others.map((bill, index) => receiptRowOf(bill, saved.length + index))];
    setReceiptItems(rows);
    calculateReceiptSummary(rows);
    setReceiptEdit(null);
  }, [receiptEdit, isFormReadOnly, receiptBillsStatus, openingBillsReady]);

  const handleSelectAllCollectionBills = (checked) => {
    setBillItems((prev) =>
      prev.map((item) => ({
        ...item,
        selected: checked,
        collectionAmt: checked ? Number(item.balance) || 0 : 0
      }))
    );
  };
  const isSameCollectionBill = (first, second) =>
    clean(first.billSeries) === clean(second.billSeries) && clean(first.billNo) === clean(second.billNo);
  // A row whose receipt is already saved stays on the voucher when bills are
  // selected again.
  const replaceCollectionBills = (bills) => {
    setBillItems((previous) => {
      const collected = previous.filter((item) => item.selected && item.receiptId);
      return [...collected, ...bills.filter((bill) => !collected.some((item) => isSameCollectionBill(item, bill)))];
    });
  };
  const collectionAmountOf = (bill) => bill.receiptId
    ? Number(bill.receiptAmt) || 0
    : Math.max(roundPaymentAmount((Number(bill.balance) || 0) - (Number(bill.discount) || 0)), 0);
  const handleBillSelectionConfirm = (selectedBillsData) => {
    replaceCollectionBills(
      selectedBillsData.map((bill) => ({
        ...bill,
        collectionAmt: bill.selected ? (bill.balance || 0) : 0,
        selected: bill.selected || false
      }))
    );
  };

  const handleSalesmanSelectionConfirm = (selectedSalesmenData) => {
    let allBills = [];

    selectedSalesmenData.forEach((salesman) => {
      if (salesman.selected) {
        const bills = (salesman.bills || []).map(bill => ({
          ...bill,
          selected: true,
          collectionAmt: bill.balance || 0
        }));
        allBills = [...allBills, ...bills];
      }
    });

    // Remove duplicates based on bill id
    const uniqueBills = allBills.filter((bill, index, self) =>
      index === self.findIndex(b => b.id === bill.id)
    );

    replaceCollectionBills(uniqueBills);
  };

  const handleAreaSelectionConfirm = (selectedAreasData) => {
    let allBills = [];

    selectedAreasData.forEach((area) => {
      if (area.selected) {
        const bills = (area.bills || []).map(bill => ({
          ...bill,
          selected: true,
          collectionAmt: bill.balance || 0
        }));
        allBills = [...allBills, ...bills];
      }
    });

    // Remove duplicates based on bill id
    const uniqueBills = allBills.filter((bill, index, self) =>
      index === self.findIndex(b => b.id === bill.id)
    );

    replaceCollectionBills(uniqueBills);
  };
  // =========================
  // RECEIPT FUNCTIONS
  // =========================
  const clearReceiptBills = () => {
    receiptAllocationKept.current = false;
    setReceiptItems([]);
    calculateReceiptSummary([]);
  };
  const calculateReceiptSummary = (items) => {
    let totalAdjusted = 0, totalDiscount = 0, totalBalance = 0;

    items.forEach((item) => {
      totalAdjusted += Number(item.nowAdjust) || 0;
      totalDiscount += Number(item.discAmount) || 0;
      totalBalance += Number(item.balanceAmt) || 0;
    });

    setReceiptSummary({
      totalAdjusted,
      totalDiscount,
      balanceAmount: totalBalance
    });
  };

  const addReceiptItem = () => {
    setReceiptItems([...receiptItems, {
      id: Date.now(),
      srNo: receiptItems.length + 1,
      trnSeries: "", trnNo: "", trnDate: "", amount: 0, adjustAmt: 0,
      balanceAmt: 0, nowAdjust: 0, discount: 0, discAmount: 0, remark: ""
    }]);
  };

  const updateReceiptItem = (index, field, value) => {
    const receiptLimit = Math.max(
      Number(receiptFormData.receiptAmount) || 0,
      0
    );

    const items = receiptItems.map((item) => ({ ...item }));
    const currentItem = items[index];

    if (!currentItem) return;
    if (field === "remark") {
      currentItem.remark = value;
      setReceiptItems(items);
      return;
    }
    receiptAllocationKept.current = true;

    if (field === "nowAdjust") {
      const enteredValue =
        value === "" ? "" : Math.max(Number(value) || 0, 0);

      /*
        IMPORTANT:
        Do not use currentItem.balanceAmt here because balanceAmt changes
        whenever the user types.
  
        Original available balance is:
        Bill Amount - Previously Adjusted Amount
      */
      const originalRowBalance = Math.max(
        (Number(currentItem.amount) || 0) -
        (Number(currentItem.adjustAmt) || 0),
        0
      );

      const otherRowsTotal = items.reduce((sum, item, itemIndex) => {
        if (itemIndex === index) return sum;

        return sum + (Number(item.nowAdjust) || 0);
      }, 0);

      const remainingReceiptAmount = Math.max(
        receiptLimit - otherRowsTotal,
        0
      );

      if (enteredValue === "") {
        currentItem.nowAdjust = "";
      } else {
        currentItem.nowAdjust = Number(
          Math.min(
            enteredValue,
            originalRowBalance,
            remainingReceiptAmount
          ).toFixed(2)
        );
      }
    } else if (field === "discount") {
      currentItem.discount =
        value === "" ? "" : Math.max(Number(value) || 0, 0);
    } else {
      currentItem[field] = value;
    }

    const amount = Number(currentItem.amount) || 0;
    const previouslyAdjusted = Number(currentItem.adjustAmt) || 0;
    const nowAdjust = Number(currentItem.nowAdjust) || 0;
    const discountPercentage = Number(currentItem.discount) || 0;

    const originalBalance = Math.max(
      amount - previouslyAdjusted,
      0
    );

    const discAmount =
      (nowAdjust * discountPercentage) / 100;

    currentItem.discAmount = Number(discAmount.toFixed(2));

    currentItem.balanceAmt = Number(
      Math.max(
        originalBalance - nowAdjust - discAmount,
        0
      ).toFixed(2)
    );

    setReceiptItems(items);
    calculateReceiptSummary(items);
  };


  const distributeReceiptAmountToBills = (bills, receiptAmount) => {
    let remainingAmount = Number(receiptAmount) || 0;

    return bills.map((bill, index) => {
      const billBalance = Number(bill.balance) || 0;
      const nowAdjust = Math.min(billBalance, remainingAmount);

      remainingAmount -= nowAdjust;

      return {
        id: Date.now() + index,
        srNo: index + 1,
        trnSeries: bill.billSeries,
        openingTransactionId: bill.openingTransactionId,
        trnNo: bill.billNo,
        trnDate: bill.trnDate,
        amount: bill.amount,
        adjustAmt: bill.adjusted,
        balanceAmt: billBalance - nowAdjust,
        nowAdjust,
        discount: 0,
        discAmount: 0,
        remark: ""
      };
    });
  };
 const loadReceiptBillBySeriesNo = (
  billSeries,
  billNo
) => {
    if (receiptBillsStatus !== "ready") {
      alert(receiptBillsStatus === "error" ? "Outstanding bills could not be loaded. Reopen the receipt form and try again." : "Outstanding bills are still loading. Please wait.");
      return false;
    }
    const enteredSeries = String(billSeries || "").trim();
    const enteredBillNo = String(billNo || "").trim();

    if (!enteredBillNo) {
      return false;
    }

    let matchingBills = [];

    // When Bill Series is entered, match both Series and Bill No.
    if (enteredSeries) {
      matchingBills = pendingBills.filter(
        (bill) =>
          clean(bill.billSeries) === clean(enteredSeries) &&
          clean(bill.billNo) === clean(enteredBillNo)
      );
    } else {
      // First preference: Bill No with blank Bill Series.
      const blankSeriesBills = pendingBills.filter(
        (bill) =>
          clean(bill.billNo) === clean(enteredBillNo) &&
          !String(bill.billSeries || "").trim()
      );

      if (blankSeriesBills.length > 0) {
        matchingBills = blankSeriesBills;
      } else {
        // If no blank-series bill exists, search only by Bill No.
        matchingBills = pendingBills.filter(
          (bill) => clean(bill.billNo) === clean(enteredBillNo)
        );
      }
    }

 if (
  matchingBills.length === 0
) {
  alert(
    enteredSeries
      ? `Outstanding bill ${enteredSeries}-${enteredBillNo} was not found.`
      : `Outstanding Bill No ${enteredBillNo} was not found.`
  );

  return false;
}

    // When Bill No exists in multiple series, ask for the series.
    if (!enteredSeries && matchingBills.length > 1) {
      const uniqueSeries = [
        ...new Set(
          matchingBills.map((bill) =>
            String(bill.billSeries || "").trim() || "No Series"
          )
        )
      ];

      alert(
        `Bill No ${enteredBillNo} exists in multiple series: ${uniqueSeries.join(
          ", "
        )}. Please enter the Bill Series.`
      );

      return false;
    }

    const selectedBill = matchingBills[0];

    // Load all outstanding bills belonging to the selected bill's party.
    const partyBills = pendingBills.filter(
      (bill) => isBillOfParty(bill, { code: selectedBill.partyCode, name: selectedBill.party })
    );

    // Keep the entered bill as the first row.
    const orderedBills = [
      selectedBill,
      ...partyBills.filter(
        (bill) =>
          !(
            clean(bill.billSeries) === clean(selectedBill.billSeries) &&
            clean(bill.billNo) === clean(selectedBill.billNo)
          )
      )
    ];

    const receiptAmount = Number(selectedBill.balance) || 0;

    const billRows = distributeReceiptAmountToBills(
      orderedBills,
      receiptAmount
    );

    receiptAllocationKept.current = false;
    setReceiptItems(billRows);

 setReceiptFormData(
  (previous) => ({
    ...previous,

    billSeries:
      selectedBill
        .billSeries ||
      "",

    billNo:
      selectedBill
        .billNo ||
      "",

    partyId: selectedBill.partyCode || "",

    partyName:
      selectedBill
        .party ||
      "",

    salesman:
      selectedBill
        .salesman ||
      previous.salesman ||
      "",

    receiptAmount:
      receiptAmount,
  })
);

    calculateReceiptSummary(billRows);

    setPartySuggestions([]);

    setTimeout(() => {
      const firstNowAdjust = document.querySelector(
        ".receipt-entry-table tbody tr:first-child input[type='number']"
      );

      if (firstNowAdjust) {
        firstNowAdjust.focus();
        firstNowAdjust.select();
      }
    }, 100);

    return true;
  };
  const handleReceiptInput = (event) => {
    const {
      name,
      value
    } = event.target;

    // Bills allocated by hand or saved with the receipt stay as they are; the
    // grid shows when they no longer fit the amount.
    if (name === "receiptAmount" && !receiptAllocationKept.current) {
      const partyName = String(receiptFormData.partyName || "").trim();
      const sourceBills = receiptItems.length
        ? receiptItems.map((item) => ({
            ...item,
            billSeries: item.trnSeries || item.billSeries || "",
            billNo: item.trnNo || item.billNo || "",
            trnDate: item.trnDate || item.billDate || "",
            adjusted: Number(item.adjustAmt || 0),
            balance: Math.max(Number(item.amount || 0) - Number(item.adjustAmt || 0), 0),
          }))
        : pendingBills.filter((bill, index, bills) =>
            partyName && (receiptFormData.partyId || !bills.some((other) => clean(other.party) === clean(partyName) && clean(other.partyCode) !== clean(bill.partyCode))) && isBillOfParty(bill, { code: receiptFormData.partyId, name: partyName })
          );
      const adjustedItems = distributeReceiptAmountToBills(sourceBills, value).map((item, index) => ({ ...item, remark: receiptItems[index]?.remark || item.remark || "" }));
      setReceiptItems(adjustedItems);
      calculateReceiptSummary(adjustedItems);
    }

    setReceiptFormData((previous) => {
      const updatedData = {
        ...previous,
        [name]: value
      };

      if (name === "salesman") {
        const normalizeValue = (candidate) =>
          String(candidate || "").trim().toLowerCase();
        const selectedSalesman = (salesmen || []).find((salesman) => {
          const code = String(
            salesman.salesmanCode ||
            salesman.code ||
            ""
          ).trim();
          const displayName = String(
            salesman.name ||
            salesman.salesmanName ||
            code
          ).trim();
          return (
            normalizeValue(code) === normalizeValue(value) ||
            normalizeValue(displayName) === normalizeValue(value)
          );
        });
        updatedData.salesman = selectedSalesman
          ? selectedSalesman.salesmanName || selectedSalesman.name || value
          : value;
        updatedData.salesmanId = selectedSalesman
          ? selectedSalesman.salesmanCode || selectedSalesman.code || ""
          : "";
        updatedData.salesmanName = updatedData.salesman;
      }

      /*
       * Keep drawerBank and drawerBankName synchronized.
       */
      if (name === "drawerBank") {
        updatedData.drawerBank =
          value;

        updatedData.drawerBankName =
          value;
      }

      if (name === "receiptMode" && String(value || "").trim() !== "Cheque") {
        updatedData.chequeNo = "";
        updatedData.chequeDate = "";
        updatedData.drawerBank = "";
        updatedData.drawerBankName = "";
        updatedData.drawerBankId = "";
        updatedData.micr = "";
      }
      if (name === "receiptMode" && /^(cheque)?$/i.test(String(value || "").trim())) updatedData.transactionNo = "";

      /*
       * Keep Bank/Cash clean when Cash is selected.
       */
      if (name === "bankCash") {
        const isCash = /^cash$/i.test(String(value || "").trim());
        const existingMode = String(
          previous.receiptMode || previous.paymentMode || ""
        ).trim();
        const selectedAccount = isCash ? null : (bankCashAccounts || []).find((account) =>
          String(getBankAccountName(account)).trim().toLowerCase() === String(value || "").trim().toLowerCase()
        );
        const defaultMode = String(selectedAccount?.defaultPaymentMode || "").trim();
        updatedData.receiptMode = isCash
          ? "Cash"
          : value
            ? ((!/^cash$/i.test(existingMode) && existingMode) ? existingMode : (defaultMode || "Cheque"))
            : "";
        updatedData.paymentMode = "";
        if (isCash) updatedData.transactionNo = "";
        if (isCash || updatedData.receiptMode !== "Cheque") {
          updatedData.chequeNo = "";
          updatedData.chequeDate = "";
          updatedData.drawerBank = "";
          updatedData.drawerBankName = "";
          updatedData.drawerBankId = "";
          updatedData.micr = "";
        }
      }

      return updatedData;
    });
  };
  const handleReceiptBillKeyDown = (e) => {
    if (e.key !== "Enter") {
      return;
    }

    e.preventDefault();

    const enteredBillNo = String(receiptFormData.billNo || "").trim();
    const enteredBillSeries = String(
      receiptFormData.billSeries || ""
    ).trim();

    if (!enteredBillNo) {
      alert("Please enter Bill No.");
      return;
    }

   loadReceiptBillBySeriesNo(
  enteredBillSeries,
  enteredBillNo
);
  };
  // Customers to choose from: those with open bills and every customer account,
  // one entry per account code so that equal names stay apart.
  const findReceiptParties = (search) => {
    const parties = new Map();
    const add = (code, name, pending) => {
      if (!String(name || "").trim() || !(clean(name).includes(search) || clean(code).includes(search))) return;
      const id = clean(code) || `name:${clean(name)}`;
      const known = parties.get(id) || { code: String(code || "").trim(), name: String(name).trim(), pending: 0 };
      parties.set(id, { ...known, pending: known.pending + pending });
    };
    pendingBills.forEach((bill) => add(bill.partyCode, bill.party, 1));
    receiptCustomers.forEach((customer) => add(customer.accountCode, customer.accountName, 0));
    return [...parties.values()].sort((first, second) => (second.pending > 0) - (first.pending > 0) || first.name.localeCompare(second.name)).slice(0, 20);
  };
  const handlePartyTyping = async (event) => {
    const { value } = event.target;
    if (receiptPartyQuestion.current) return;
    // The bills in the grid belong to the customer shown. Another customer needs
    // other bills, so the grid is emptied, after a question when bills are adjusted.
    if (receiptItems.length && clean(value) !== clean(receiptFormData.partyName)) {
      if (receiptItems.some((item) => Number(item.nowAdjust) > 0 || Number(item.discAmount) > 0)) {
        receiptPartyQuestion.current = true;
        const confirmed = await appConfirm({
          type: "warning", title: "Change the customer?",
          message: `The bill adjustments entered for ${receiptFormData.partyName || "this customer"} will be removed.`,
          confirmText: "Change Customer", cancelText: "Keep Customer",
        });
        receiptPartyQuestion.current = false;
        if (!confirmed) return;
        markTransactionFormDirty();
      }
      clearReceiptBills();
    }
    setPartySearchActive(true);
    setActivePartySuggestionIndex(-1);
    setReceiptFormData((previous) => clean(value) === clean(previous.partyName)
      ? { ...previous, partyName: value }
      : { ...previous, partyName: value, partyId: "", billSeries: "", billNo: "" });
    const parties = clean(value) && receiptBillsStatus === "ready" ? findReceiptParties(clean(value)) : [];
    setPartySuggestions(parties);
    setPartyNotFound(Boolean(clean(value)) && receiptBillsStatus === "ready" && !parties.length);
  };
  const handlePartyKeyDown = (e) => {
    if (!partySearchActive) return;

    if (e.key === "ArrowDown") {
      e.preventDefault();

      if (partySuggestions.length === 0) return;

      setActivePartySuggestionIndex((prev) => {
        if (prev < partySuggestions.length - 1) {
          return prev + 1;
        }

        return 0;
      });

      return;
    }

    if (e.key === "ArrowUp") {
      e.preventDefault();

      if (partySuggestions.length === 0) return;

      setActivePartySuggestionIndex((prev) => {
        if (prev > 0) {
          return prev - 1;
        }

        return partySuggestions.length - 1;
      });

      return;
    }

    if (e.key === "Enter") {
      e.preventDefault();

      if (
        activePartySuggestionIndex >= 0 &&
        partySuggestions[activePartySuggestionIndex]
      ) {
        selectParty(
          partySuggestions[activePartySuggestionIndex]
        );
        return;
      }

      if (partySuggestions.length === 1) {
        selectParty(partySuggestions[0]);
        return;
      }

      const exactParties = partySuggestions.filter((party) =>
        [party.name, party.code].some((value) => clean(value) === clean(receiptFormData.partyName)));

      // Equal names are left for the operator to choose by code.
      if (exactParties.length === 1) {
        selectParty(exactParties[0]);
      }

      return;
    }

    if (e.key === "Escape") {
      e.preventDefault();

      setPartySuggestions([]);
      setPartyNotFound(false);
      setPartySearchActive(false);
      setActivePartySuggestionIndex(-1);
    }
  };
const selectParty = (party) => {
  const selectedParty = party.name;
  const filteredBills = pendingBills.filter((bill) => isBillOfParty(bill, party));

  setPartySuggestions([]);
  setPartyNotFound(false);
  setPartySearchActive(false);
  setActivePartySuggestionIndex(-1);

  if (
    filteredBills.length === 0
  ) {
    // No open bills: the receipt is saved as the customer's unallocated credit.
    if (receiptItems.length && clean(party.code || party.name) !== clean(receiptFormData.partyId || receiptFormData.partyName)) clearReceiptBills();
    setReceiptFormData(
      (previous) => ({
        ...previous,
        partyId: party.code,
        partyName:
          selectedParty,
      })
    );

    return;
  }

  const currentBillSeries =
    String(
      receiptFormData
        .billSeries || ""
    ).trim();

  const currentBillNo =
    String(
      receiptFormData
        .billNo || ""
    ).trim();

  /*
   * Check whether a bill was already loaded
   * using Bill Series + Bill No.
   */
  const alreadyLoadedBill =
    filteredBills.find(
      (bill) =>
        clean(
          bill.billSeries
        ) ===
          clean(
            currentBillSeries
          ) &&
        clean(
          bill.billNo
        ) ===
          clean(
            currentBillNo
          )
    );

  /*
   * When the currently loaded bill belongs
   * to the selected party, preserve everything.
   */
  if (alreadyLoadedBill && receiptItems.length) {
    setReceiptFormData(
      (previous) => ({
        ...previous,
        partyId: party.code,

        partyName:
          selectedParty,

        salesman:
          previous.salesman ||
          alreadyLoadedBill
            .salesman ||
          "",
      })
    );

    return;
  }

  /*
   * Party-wise loading:
   * Load all outstanding bills for the party.
   */
  const billRows = filteredBills.map(receiptRowOf);

  receiptAllocationKept.current = false;
  setReceiptItems(
    billRows
  );

  /*
   * Preserve unrelated form fields such as:
   * Receipt No, Receipt Date, Bank/Cash,
   * Cheque details, Narration, etc.
   */
  setReceiptFormData(
    (previous) => ({
      ...previous,

      partyId: party.code,

      partyName:
        selectedParty,

      /*
       * Party-wise mode does not represent one
       * specific bill, so clear only these fields.
       */
      billSeries: "",
      billNo: "",

      salesman:
        filteredBills[0]
          ?.salesman ||
        previous.salesman ||
        "",

      /*
       * Do not automatically delete a manually
       * entered receipt amount.
       */
      receiptAmount:
        previous.receiptAmount,
    })
  );

  calculateReceiptSummary(
    billRows
  );

  setTimeout(() => {
    const receiptAmountInput =
      document.querySelector(
        'input[name="receiptAmount"]'
      );

    if (
      receiptAmountInput
    ) {
      receiptAmountInput.focus();
      receiptAmountInput.select();
    }
  }, 100);
};

  const saveReceipt = async () => {
    try {
      const receiptNumber =
        requireVoucherNumber(
          receiptFormData.rno,
          "Receipt"
        );

      if (!receiptNumber) {
        return;
      }
      // The grid edits discount and discAmount; the saved copies are only a fallback.
      const adjustedReceiptBills =
        receiptItems
          .filter((item) => {
            const nowAdjust =
              Number(
                item.nowAdjust
              ) || 0;

            const discAmt =
              Number(
                item.discAmount ??
                item.discAmt
              ) || 0;

            return (
              nowAdjust > 0 ||
              discAmt > 0
            );
          })
          .map((item) => {
            return {
              openingTransactionId: item.openingTransactionId,
              trnSeries:
                String(
                  item.trnSeries ||
                  item.billSeries ||
                  ""
                ).trim(),

              trnNo:
                String(
                  item.trnNo ||
                  item.billNo ||
                  ""
                ).trim(),

              trnDate:
                item.trnDate ||
                item.billDate ||
                "",

              amount:
                Number(
                  item.amount
                ) || 0,

              adjustAmt:
                Number(
                  item.adjustAmt
                ) || 0,

              balanceAmt:
                Number(
                  item.balanceAmt
                ) || 0,

              nowAdjust:
                Number(
                  item.nowAdjust
                ) || 0,

              discountPercent:
                Number(
                  item.discount ??
                  item.discountPercent
                ) || 0,

              discAmt:
                Number(
                  item.discAmount ??
                  item.discAmt
                ) || 0,

              remark:
                String(
                  item.remark || ""
                ).trim()
            };
          });

      const receiptAmount =
        Number(
          receiptFormData.receiptAmount
        ) || 0;

      if (receiptAmount <= 0) {
        alert(
          "Enter a receipt amount greater than zero."
        );
        return;
      }

      const paymentAccount = String(receiptFormData.bankCash || "").trim();
      const isCashReceipt = /^cash$/i.test(paymentAccount);
      if (!paymentAccount) {
        alert("Please select Cash or a Bank account before saving the receipt.");
        return;
      }
      if (!isCashReceipt && !String(receiptFormData.receiptMode || receiptFormData.paymentMode || "").trim()) {
        alert("Please select a payment mode for this bank receipt.");
        return;
      }
      if (String(receiptFormData.receiptMode || receiptFormData.paymentMode || "") === "Cheque" && !String(receiptFormData.chequeNo || "").trim()) {
        alert("Cheque or reference number is required for a bank receipt.");
        return;
      }
      if (!String(receiptFormData.partyId || receiptFormData.partyName || "").trim()) {
        alert("Please select the party receiving this amount.");
        return;
      }
      const allocatedAmount = adjustedReceiptBills.reduce(
        (total, bill) => total + Number(bill.nowAdjust || 0),
        0
      );
      if (allocatedAmount > receiptAmount + 0.01) {
        alert(`The bills are adjusted by ₹${allocatedAmount.toFixed(2)}, more than the received ₹${receiptAmount.toFixed(2)}. Correct the bills or the amount.`);
        return;
      }
      const unadjustedAmount = Number(Math.max(receiptAmount - allocatedAmount, 0).toFixed(2));
      const firstAdjustedBill = adjustedReceiptBills[0] || {};

      const distributorId =
        receiptFormData.distributorId ||
        localStorage.getItem(
          "distributorId"
        ) ||
        "";

      const firmId =
        receiptFormData.firmId ||
        localStorage.getItem(
          "firmId"
        ) ||
        "";

      if (
        !distributorId ||
        !firmId
      ) {
        alert(
          "Distributor ID or Firm ID is missing."
        );
        return;
      }

      const payload = {
        ...receiptFormData,
        chequeNo: String(receiptFormData.receiptMode || "") === "Cheque" ? (receiptFormData.chequeNo || "") : "",
        chequeDate: String(receiptFormData.receiptMode || "") === "Cheque" ? (receiptFormData.chequeDate || "") : "",
        transactionNo: isCashReceipt || receiptFormData.receiptMode === "Cheque" ? "" : String(receiptFormData.transactionNo || "").trim(),
        ...(editReceiptId ? { expectedUpdatedAt: openedVersion.current } : {}),

        rno: receiptNumber,
        receiptSeries: receiptNumberSeries,

        billSeries:
          firstAdjustedBill.trnSeries ||
          receiptFormData.billSeries ||
          "",

        billNo:
          firstAdjustedBill.trnNo ||
          receiptFormData.billNo ||
          "",

        salesmanName:
          receiptFormData.salesmanName ||
          receiptFormData.salesman ||
          "",

        bankCash:
          receiptFormData.bankCash ||
          "",

        drawerBankId:
          receiptFormData.drawerBankId ||
          "",

        drawerBank:
          receiptFormData.drawerBank ||
          receiptFormData.drawerBankName ||
          "",

        drawerBankName:
          receiptFormData.drawerBank ||
          receiptFormData.drawerBankName ||
          "",

        receiptAmount,
        unadjustedAmount,

        receiptBills:
          adjustedReceiptBills,

        distributorId,
        firmId
      };

      const isEditing =
        Boolean(editReceiptId);

      const requestUrl =
        isEditing
          ? `${API_URL}/transaction/receipt/${encodeURIComponent(
            editReceiptId
          )}`
          : `${API_URL}/transaction/receipt`;

      const response =
        await secureFetch(requestUrl, {
          method:
            isEditing
              ? "PUT"
              : "POST",

          headers: {
            "Content-Type":
              "application/json",
            "Idempotency-Key": receiptIdempotencyKey.current,
          },

          body:
            JSON.stringify(payload)
        });

      const result =
        await response.json();

      if (
        !response.ok ||
        result.success === false
      ) {
        throw new Error(
          result.message ||
          (isEditing
            ? "Receipt update failed."
            : "Receipt save failed.")
        );
      }

      notifyReceiptCommitted();
      if (collectionReceiptBillId) {
        // Saved from a Collection Voucher row: give the row its receipt and
        // stay on the voucher.
        const saved = result.data || {};
        const settled = (saved.receiptBills || [])[0] || {};
        setBillItems((previous) => previous.map((item) => item.id === collectionReceiptBillId ? {
          ...item,
          selected: true,
          collectionAmt: Number(settled.nowAdjust) || 0,
          receiptAmt: Number(settled.nowAdjust) || 0,
          discount: Number(settled.discAmt) || 0,
          recSeries: saved.receiptSeries || saved.billSeries || "",
          recVNo: String(saved.rno || ""),
          receiptId: saved._id || "",
          receiptMode: saved.receiptMode || "",
        } : item));
        setShowCollectionReceiptModal(false);
        setCollectionReceiptBillId(null);
        resetReceiptForm();
        alertDone(`Receipt ${voucherLabel(saved.receiptSeries, saved.rno)} saved and added to this collection.`);
        await loadOpeningBills();
        return;
      }
      const savedReceipt = result.data || {};
      alertDone(`Receipt ${voucherLabel(savedReceipt.receiptSeries || savedReceipt.billSeries || receiptNumberSeries, savedReceipt.rno || receiptNumber)} ${isEditing ? "updated" : "saved"} successfully.`);

      /*
       * Do not dispatch ADD_RECEIPT here.
       * It causes duplicate frontend data during update.
       */

      resetReceiptForm();

      await loadOpeningBills();

      setReceiptListCurrentPage(1);

      await loadReceiptList({
        page: 1,

        limit:
          receiptListRowsPerPage,

        search:
          receiptListSearchDebounced,

        filters:
          receiptAppliedFilters
      });

      openTransactionList(
        "Receipt"
      );
    } catch (error) {
      console.error(
        "RECEIPT SAVE/UPDATE ERROR =",
        error
      );

      alertFailed(error.message || "The receipt could not be saved.");
    }
  };
  const resetReceiptForm = () => {
  receiptAllocationKept.current = false;
  setReceiptEdit(null);
  receiptIdempotencyKey.current = globalThis.crypto?.randomUUID?.() || `receipt-${Date.now()}-${Math.random().toString(36).slice(2)}`;
  setEditReceiptId(null);

  setReceiptFormData({
    receiptDate:
      new Date()
        .toISOString()
        .split("T")[0],

    rno:
      autoVoucherNo === true
        ? String(
            (state.receipts?.length ||
              0) + 1
          )
        : "",

    receiptSeries: receiptSeriesList.suggested,
    billSeries: "",
    billNo: "",

    salesman: "",
    salesmanId: "",
    salesmanName: "",

    partyId: "",
    partyName: "",

    narration: "",

    bankCash: "",
    receiptMode: "",
    paymentMode: "",
    loadNo: "",

    receiptAmount: "",

    chequeNo: "",
    chequeDate: "",
    transactionNo: "",
    upiId: "",

    rloadNo: "",

    drawerBankId: "",
    drawerBank: "",
    drawerBankName: "",

    micr: "",

    pdcType:
      "LOCAL BANK",

    companyId: "",

    firmId:
      localStorage.getItem(
        "firmId"
      ) || "",

    distributorId:
      localStorage.getItem(
        "distributorId"
      ) || "",
  });

  setReceiptItems([]);
  setPartySuggestions([]);

  setReceiptSummary({
    totalAdjusted: 0,
    balanceAmount: 0,
    totalDiscount: 0,
  });
};
  const editReceipt = (receipt) => {
    const header = {
      ...(receipt?.originalItem || receipt || {}),
      ...(receipt?.header || {}),
    };
    const normalizeSalesmanValue = (value) =>
      String(value || "").trim().toLowerCase();
    const rawSalesmanValue = String(
      header.salesmanName ||
      header.salesman ||
      header.salesmanId ||
      ""
    ).trim();
    const matchedSalesman = (salesmen || []).find((salesman) => {
      const code = String(
        salesman.salesmanCode ||
        salesman.code ||
        ""
      ).trim();
      const name = String(
        salesman.salesmanName ||
        salesman.name ||
        ""
      ).trim();
      return (
        normalizeSalesmanValue(code) === normalizeSalesmanValue(header.salesmanId) ||
        normalizeSalesmanValue(code) === normalizeSalesmanValue(rawSalesmanValue) ||
        normalizeSalesmanValue(name) === normalizeSalesmanValue(rawSalesmanValue)
      );
    });
    const salesmanName =
      matchedSalesman?.salesmanName ||
      matchedSalesman?.name ||
      rawSalesmanValue;

    const receiptId =
      receipt?.id ||
      receipt?._id ||
      header?._id ||
      "";

    if (!receiptId) {
      alertFailed("This receipt has no saved reference. Refresh the list and open it again.");
      return;
    }
    openedVersion.current = header.updatedAt || "";

    setEditReceiptId(receiptId);

    setReceiptFormData({
      receiptDate:
        header.receiptDate ||
        businessDateIST(),

      rno:
        header.rno || "",

      receiptSeries:
        header.receiptSeries || header.billSeries || "",

      // Receipts with their own series keep the bill's series on the bill line.
      billSeries:
        (header.receiptSeries && (receipt.items || receipt.receiptBills || [])[0]?.trnSeries) || header.billSeries || "",

      billNo:
        header.billNo || "",

      salesman:
        salesmanName,

      salesmanId:
        header.salesmanId ||
        matchedSalesman?.salesmanCode ||
        matchedSalesman?.code ||
        "",

      salesmanName:
        salesmanName,

      receiptSource:
        header.receiptSource || "",

      receiptMode:
        header.receiptMode ||
        header.paymentMode ||
        "",

      paymentMode:
        header.paymentMode || "",

      upiId:
        header.upiId || "",

      transactionNo:
        header.transactionNo || header.upiId || "",

      loadSeries:
        header.loadSeries || "",

      partyId:
        header.partyId || "",

      partyName:
        header.partyName || "",

      narration:
        header.narration || "",

      bankCash:
        resolveBankCashAccountName(
          header.bankCash ||
          header.bankCashName ||
          ""
        ),

      drawerBankId:
        header.drawerBankId || "",

      drawerBank:
        header.drawerBankName ||
        header.drawerBank ||
        "",

      drawerBankName:
        header.drawerBankName ||
        header.drawerBank ||
        "",

      loadNo:
        header.loadNo || "",

      receiptAmount:
        String(
          Number(
            header.receiptAmount || 0
          )
        ),

      chequeNo:
        header.chequeNo || "",

      chequeDate:
        header.chequeDate || "",

      rloadNo:
        header.rloadNo || "",

      micr:
        header.micr || "",

      pdcType:
        header.pdcType ||
        "LOCAL BANK",

      docketNo:
        header.docketNo || "",

      addUser:
        header.addUser || "",

      editUser:
        header.editUser || "",

      companyId:
        header.companyId || "",

      firmId:
        header.firmId ||
        localStorage.getItem("firmId") ||
        "",

      distributorId:
        header.distributorId ||
        localStorage.getItem(
          "distributorId"
        ) ||
        ""
    });

    const existingItems =
      Array.isArray(
        receipt?.receiptBills
      )
        ? receipt.receiptBills
        : Array.isArray(receipt?.items)
          ? receipt.items
          : [];

    const mappedItems =
      existingItems.map(
        (item, index) => {
          const discAmt =
            Number(
              item.discAmt ??
              item.discAmount ??
              0
            );

          // Only the discount amount is saved; the percentage is worked out from it.
          const discountPercent =
            Number(item.discountPercent ?? item.discount ?? 0) ||
            (discAmt > 0 && Number(item.nowAdjust) > 0 ? Number((discAmt * 100 / Number(item.nowAdjust)).toFixed(4)) : 0);

          return {
            ...item,

            id:
              item._id ||
              item.id ||
              `${receiptId}-${index}`,

            srNo:
              index + 1,

            trnSeries:
              item.trnSeries ||
              item.billSeries ||
              "",

            trnNo:
              item.trnNo ||
              item.billNo ||
              "",

            trnDate:
              item.trnDate ||
              item.billDate ||
              "",

            amount:
              Number(
                item.amount || 0
              ),

            adjustAmt:
              Number(
                item.adjustAmt || 0
              ),

            balanceAmt:
              Number(
                item.balanceAmt || 0
              ),

            nowAdjust:
              Number(
                item.nowAdjust || 0
              ),

            discount:
              discountPercent,

            discountPercent,

            discAmt,

            discAmount:
              discAmt,

            remark:
              item.remark || ""
          };
        }
      );

    setReceiptItems(mappedItems);
    calculateReceiptSummary(mappedItems);
    receiptAllocationKept.current = true;
    // The bills are read again for this receipt before their balances are shown.
    setReceiptBillsStatus("loading");
    setOpeningBillsReady(false);
    setReceiptEdit({ items: mappedItems, party: { code: header.partyId || "", name: header.partyName || "" }, settlement: header.receiptSource === "SETTLE_LOAD" });

    setPartySuggestions([]);
    setPartySearchActive(false);
    setPartyNotFound(false);

    setTransactionFormMode(
      (previous) => ({
        ...(previous || {}),
        Receipt: true
      })
    );
  };
  const deleteReceipt = async (
    id
  ) => {
    if (!id) {
      await alertFailed("This receipt has no saved reference. Refresh the list and try again.");
      return;
    }
    const cancelledRow = (state.receipts || []).find((receipt) => receipt.id === id)?.originalItem || {};
    const cancelledLabel = `Receipt ${voucherLabel(cancelledRow.receiptSeries || cancelledRow.billSeries, cancelledRow.rno)}`;

    const confirmed = await appConfirm({
      type: "danger",
      title: "Cancel receipt?",
      message: `${cancelledLabel} will be cancelled. Its bills become outstanding again.`,
      confirmText: "Cancel Receipt",
      cancelText: "Keep",
    });

    if (!confirmed) {
      return;
    }

    try {
      const response = await secureFetch(
        `${API_URL}/transaction/receipt/${encodeURIComponent(
          id
        )}`,
        {
          method: "DELETE",
        }
      );

      const result =
        await response.json();

      if (
        !response.ok ||
        result.success === false
      ) {
        throw new Error(
          result.message ||
          "Receipt deletion failed."
        );
      }

      notifyReceiptCommitted();
      /*
       * Calculate the valid page after deletion.
       */
      const recordsAfterDelete =
        Math.max(
          receiptListTotalRecords - 1,
          0
        );

      const pagesAfterDelete =
        Math.max(
          Math.ceil(
            recordsAfterDelete /
            receiptListRowsPerPage
          ),
          1
        );

      const pageAfterDelete =
        Math.min(
          receiptListCurrentPage,
          pagesAfterDelete
        );

      setReceiptListCurrentPage(
        pageAfterDelete
      );

      /*
       * Reload the Receipt list using the new
       * paginated endpoint.
       */
      await loadReceiptList({
        page:
          pageAfterDelete,

        limit:
          receiptListRowsPerPage,

        search:
          receiptListSearchDebounced,

        filters:
          receiptAppliedFilters,
      });

      await alertDone(`${cancelledLabel} cancelled.`);
    } catch (error) {
      console.error(
        "Receipt delete error:",
        error
      );

      await alertFailed(error.message || "The receipt could not be cancelled.");
    }
  };
  // =========================
  // JOURNAL FUNCTIONS
  // =========================
  const handleJournalInput = (e) => {
    const { name, value } = e.target;
    setJournalFormData({ ...journalFormData, [name]: value });
  };

  const addJournalRow = () => {
    setJournalItems([...journalItems, {
      id: Date.now(), seqNo: journalItems.length + 1,
      accountCode: "", accountName: "", drAmount: 0, crAmount: 0
    }]);
  };

  const updateJournalItem = (index, field, value) => {
    const items = [...journalItems];

    if (field === "drAmount") {
      items[index].drAmount = value;
      if (Number(value) > 0) items[index].crAmount = 0;
    } else if (field === "crAmount") {
      items[index].crAmount = value;
      if (Number(value) > 0) items[index].drAmount = 0;
    } else {
      items[index][field] = value;
    }

    setJournalItems(items);
    calculateJournalSummary(items);
  };

  const calculateJournalSummary = (items) => {
    const totalDr = items.reduce((sum, i) => sum + (Number(i.drAmount) || 0), 0);
    const totalCr = items.reduce((sum, i) => sum + (Number(i.crAmount) || 0), 0);

    setJournalSummary({
      totalDr,
      totalCr,
      difference: totalDr - totalCr,
      totalEntries: items.filter(i => i.accountName).length
    });
  };
  const getAccountName = (acc) =>
    acc.accountName || acc.acName || acc.AcName || acc.name || acc.partyName || "";

  const getAccountCode = (acc) =>
    acc.accountCode || acc.acCode || acc.AcCode || acc.code || acc.id || "";

  // The form loads its own accounts, so it works before any other screen was opened.
  const [journalAccounts, setJournalAccounts] = useState({ rows: [], status: "idle", error: "" });
  const [journalAccountText, setJournalAccountText] = useState("");
  const journalAccountRequest = useRef(0);
  const loadJournalAccounts = async () => {
    const request = ++journalAccountRequest.current;
    setJournalAccounts((previous) => ({ ...previous, status: "loading", error: "" }));
    try {
      const response = await secureFetch(`${API_URL}/p0/journal-voucher/accounts`, { cache: "no-store" });
      const result = await response.json().catch(() => ({}));
      if (!response.ok || !result.success) throw new Error(result.message || "The accounts could not be loaded. If the ERP was just updated, restart the ERP server.");
      if (request === journalAccountRequest.current) setJournalAccounts({ rows: result.data || [], status: "ready", error: "" });
    } catch (error) {
      if (request === journalAccountRequest.current) setJournalAccounts((previous) => ({ ...previous, status: "error", error: error.message }));
    }
  };
  useEffect(() => {
    if (activeTransaction === "Journal Voucher" && transactionFormMode?.["Journal Voucher"]) loadJournalAccounts();
  }, [activeTransaction, transactionFormMode?.["Journal Voucher"]]);
  // Accounts with the same name are different accounts; only the code is unique.
  const findJournalAccounts = (typed) => {
    const wanted = String(typed || "").trim().toLowerCase();
    if (!wanted) return [];
    const rank = (account) => account.accountCode.toLowerCase() === wanted ? 0 : account.accountName.toLowerCase().startsWith(wanted) || account.accountCode.toLowerCase().startsWith(wanted) ? 1 : 2;
    return journalAccounts.rows.filter((account) => account.accountName.toLowerCase().includes(wanted) || account.accountCode.toLowerCase().includes(wanted))
      .sort((a, b) => rank(a) - rank(b)).slice(0, 20);
  };
  const accountSuggestions = activeAccountRow === null ? [] : findJournalAccounts(journalAccountText);
  const closeJournalAccounts = () => { setActiveAccountRow(null); setJournalAccountText(""); };
  const handleAccountSearch = (index, value) => {
    const typedValue = String(value || "");

    setJournalItems((previousItems) =>
      previousItems.map((item, itemIndex) =>
        itemIndex === index
          ? {
            ...item,
            accountName: typedValue,

            /*
            * Clear the old code when the user starts
            * manually changing the selected account.
            */
            accountCode: ""
          }
          : item
      )
    );

    setJournalAccountText(typedValue);
    setActiveAccountRow(typedValue.trim() ? index : null);
  };

  const selectAccount = (index, account) => {
    setJournalItems((previousItems) => {
      const updatedItems = previousItems.map(
        (item, itemIndex) =>
          itemIndex === index
            ? {
              ...item,
              accountCode:
                getAccountCode(account),
              accountName:
                getAccountName(account)
            }
            : item
      );

      calculateJournalSummary(updatedItems);

      return updatedItems;
    });

    closeJournalAccounts();
  };
  const saveJournalVoucher = async () => {
  const journalNumber =
    requireVoucherNumber(
      journalFormData.vNo,
      "Journal Voucher"
    );

  if (!journalNumber) {
    return;
  }

  const validItems =
    journalItems.filter(
      (item) =>
        String(
          item.accountName || ""
        ).trim() &&
        (
          Number(item.drAmount) > 0 ||
          Number(item.crAmount) > 0
        )
    );

  if (validItems.length < 2) {
    alert(
      "Please enter at least 2 journal rows."
    );
    return;
  }

  const unknownRow = validItems.find((item) => !String(item.accountCode || "").trim());
  if (unknownRow) {
    alert(`Select the account "${unknownRow.accountName}" from the list. Typed names are not used.`);
    return;
  }

  const totalDebit =
    Number(
      journalSummary.totalDr
    ) || 0;

  const totalCredit =
    Number(
      journalSummary.totalCr
    ) || 0;

  if (
    Math.abs(
      totalDebit - totalCredit
    ) > 0.01
  ) {
    alert(
      "Debit and Credit total must be equal."
    );
    return;
  }

  const payload = {
    id: Date.now(),

    header: {
      ...journalFormData,

      /*
       * Always send the validated number.
       */
      vNo:
        journalNumber,
    },

    items:
      validItems.map(
        (item, index) => ({
          ...item,
          seqNo: index + 1,

          drAmount:
            Number(
              item.drAmount
            ) || 0,

          crAmount:
            Number(
              item.crAmount
            ) || 0,
        })
      ),

    summary: {
      ...journalSummary,

      totalDr:
        totalDebit,

      totalCr:
        totalCredit,

      difference:
        Number(
          (
            totalDebit -
            totalCredit
          ).toFixed(2)
        ),
    },

    affectsOutstanding: true,
  };

  try {
    const response = await secureFetch(`${API_URL}/p0/journal-voucher${editJournalId ? `/${editJournalId}` : ""}`, {
      method: editJournalId ? "PUT" : "POST",
      headers: { "Content-Type": "application/json", ...(!editJournalId ? { "Idempotency-Key": journalIdempotencyKey.current } : {}) },
      body: JSON.stringify({ ...payload.header, lines: payload.items, summary: payload.summary, ...(editJournalId ? { expectedUpdatedAt: openedVersion.current } : {}) }),
    });
    const result = await response.json();
    if (!response.ok || result.success === false) throw new Error(result.message || "Journal Voucher save failed.");
    dispatch({ type: editJournalId ? "UPDATE_JOURNAL" : "ADD_JOURNAL", payload: result.data });
    alertDone(`Journal Voucher ${result.data?.vNo ?? journalNumber} ${editJournalId ? "updated" : "saved"}.`);
    resetTransactionFormDirty();
    setEditJournalId(null);
    journalIdempotencyKey.current = globalThis.crypto?.randomUUID?.() || `journal-${Date.now()}-${Math.random().toString(36).slice(2)}`;
    resetJournalForm();
    openTransactionList("Journal Voucher");
  } catch (error) { alertFailed(error.message || "The Journal Voucher could not be saved."); }
};

const editJournal = (journal) => {
  const header = journal.header || journal || {};
  setEditJournalId(journal._id || header._id || null);
  openedVersion.current = journal.updatedAt || header.updatedAt || "";
  setJournalFormData({ vDate: header.vDate || businessDateIST(), vNo: header.vNo || "", narr: header.narr || header.narration || "", isGst: header.isGst || "N" });
  const lines = journal.lines || journal.items || [];
  const items = lines.map((line, index) => ({ id: `${journal._id || "journal"}-${index}`, seqNo: index + 1, accountCode: line.accountCode || "", accountName: line.accountName || line.accountCode || "", drAmount: Number(line.debit ?? line.drAmount ?? 0), crAmount: Number(line.credit ?? line.crAmount ?? 0) }));
  setJournalItems(items.length ? items : [{ id: Date.now(), seqNo: 1, accountCode: "", accountName: "", drAmount: 0, crAmount: 0 }]);
  calculateJournalSummary(items);
};

const deleteJournal = async (id) => {
  if (!id) return alert("This legacy local Journal Voucher cannot be cancelled on the server.");
  const reason = await appPrompt({ title: "Cancel Journal Voucher", message: "Enter Journal Voucher cancellation reason:" });
  if (reason === null) return;
  if (!reason.trim()) return alert("Cancellation reason is required.");
  try {
    const response = await secureFetch(`${API_URL}/p0/journal-voucher/${id}`, { method: "DELETE", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ reason }) });
    const result = await response.json();
    if (!response.ok || result.success === false) throw new Error(result.message || "Journal cancellation failed.");
    dispatch({ type: "DELETE_JOURNAL", payload: id });
    journalList.reload();
    alertDone(`Journal Voucher ${journalList.data.find((row) => row._id === id)?.vNo ?? ""} cancelled.`);
  } catch (error) { alertFailed(error.message || "The Journal Voucher could not be cancelled."); }
};

const resetJournalForm = () => {
  setJournalFormData({
    vDate:
      businessDateIST(),

    vNo:
      autoVoucherNo === true
        ? String(
            (state.journals?.length ||
              0) + 1
          )
        : "",

    narr: "",
    isGst: "N",
  });

  setJournalItems([
    {
      id: Date.now(),
      seqNo: 1,
      accountCode: "",
      accountName: "",
      drAmount: 0,
      crAmount: 0,
    },
  ]);

  setJournalSummary({
    totalDr: 0,
    totalCr: 0,
    difference: 0,
    totalEntries: 0,
  });
};
  // =========================
    // PAYMENT FUNCTIONS
    // =========================
    const handlePaymentInput = (e) => {
      const { name, value } = e.target;
      setPaymentFormData((previous) => ({ ...previous, [name]: value }));
    };

    const updatePaymentAdjustment = (index, changes) => {
      setPaymentFormData((previous) => ({
        ...previous,
        adjustments: previous.adjustments.map((row, position) => position === index ? { ...row, ...changes } : row),
      }));
    };

    const updatePaymentAllocation = (index, value) => {
      setPaymentItems((previous) => previous.map((item, position) => position === index ? { ...item, newAdjusted: value } : item));
    };

    // Adjusts what the party is settled by; the server recalculates and checks it.
    const paymentSettlement = roundPaymentAmount(paymentFormData.adjustments.reduce(
      (total, row) => total + (row.drCr === "Cr" ? 1 : -1) * (Number(row.amount) || 0),
      Number(paymentFormData.amount) || 0
    ));
    const paymentAdjusted = roundPaymentAmount(paymentItems.reduce((total, item) => total + (Number(item.newAdjusted) || 0), 0));
    const paymentBillBalance = roundPaymentAmount(paymentItems.reduce((total, item) => total + paymentItemBalance(item), 0));
    const paymentBillsApply = !paymentFormData.partyCode || paymentItems.length > 0 ||
      paymentBills.status === "error" || (paymentFormData.partyGroup === "SUNDRY CREDITORS" && !isFormReadOnly);

    const loadPaymentBills = async (partyCode, savedItems = null) => {
      const request = ++paymentBillsRequest.current;
      setPaymentBills({ status: "loading", message: "" });
      try {
        const response = await secureFetch(`${API_URL}/transaction/payment/pending-bills?${new URLSearchParams({ partyCode })}`);
        const result = await response.json();
        if (!response.ok || result.success === false) throw new Error(result.message || "Pending bills could not be loaded.");
        if (request !== paymentBillsRequest.current) return;
        const pending = (result.data || []).map((bill) => ({ ...bill, id: bill.openingTransactionId || bill.purchaseId }));
        if (savedItems) {
          const pendingById = new Map(pending.map((bill) => [bill.id, bill]));
          const saved = savedItems.map((item) => {
            const current = pendingById.get(item.id);
            pendingById.delete(item.id);
            // Show the bill as it stands without this payment.
            const previouslyAdjusted = roundPaymentAmount((current ? current.previouslyAdjusted : item.amount) - Number(item.newAdjusted || 0));
            return { ...item, ...(current || {}), previouslyAdjusted: Math.max(0, previouslyAdjusted) };
          });
          setPaymentItems([...saved, ...[...pendingById.values()].map((bill) => ({ ...bill, newAdjusted: "" }))]);
          setPaymentFormData((previous) => ({ ...previous, partyGroup: result.party?.accountGroup || "" }));
        } else {
          // An amount that was already typed is left alone for the user to allocate.
          const fill = !(Number(paymentFormData.amount) > 0);
          setPaymentItems(pending.map((bill) => ({ ...bill, newAdjusted: fill ? bill.balance : "" })));
          if (fill && pending.length) {
            const total = roundPaymentAmount(pending.reduce((sum, bill) => sum + bill.balance, 0));
            setPaymentFormData((previous) => ({ ...previous, amount: String(total) }));
          }
        }
        setPaymentBills({ status: "ready", message: "" });
      } catch (error) {
        if (request !== paymentBillsRequest.current) return;
        setPaymentBills({
          status: "error",
          message: error instanceof TypeError || !error.message ? "Pending bills could not be loaded. Check the connection and retry." : error.message,
        });
      }
    };

    const selectPaymentParty = (account) => {
      paymentBillsRequest.current += 1;
      setPaymentItems([]);
      setPaymentBills({ status: "idle", message: "" });
      setPaymentFormData((previous) => ({
        ...previous, partyCode: account?.accountCode || "", partyName: account?.accountName || "", partyGroup: account?.accountGroup || "",
      }));
      if (account) loadPaymentBills(account.accountCode);
    };

    const savePayment = async () => {
      const paymentNumber =
        requireVoucherNumber(
          paymentFormData.vNo,
          "Payment Voucher"
        );

      if (!paymentNumber) {
        return;
      }

      const amount = Number(paymentFormData.amount || 0);
      const adjustments = paymentFormData.adjustments.filter((row) => row.accountCode || Number(row.amount));
      const problem = !paymentFormData.vDate ? "Voucher Date is required."
        : paymentFormData.clearingDate && paymentFormData.clearingDate < paymentFormData.vDate ? "Clearing Date cannot be before the Voucher Date."
        : !paymentFormData.bankCash ? "Select the Cash/Bank Account from the list."
        : !paymentFormData.partyCode ? "Select the Party/Account Name from the list."
        : !(amount > 0) ? "Enter a payment Amount greater than zero."
        : adjustments.some((row) => !row.accountCode) ? "Select the Adjustment Account from the list or clear its amount."
        : adjustments.some((row) => !(Number(row.amount) > 0)) ? "Enter an amount for the selected Adjustment Account."
        : paymentSettlement <= 0 ? "Debit adjustments cannot use up the whole payment amount."
        : paymentAdjusted > paymentSettlement ? `Total Adjusted (₹${paymentAdjusted.toFixed(2)}) cannot exceed the Settlement Amount (₹${paymentSettlement.toFixed(2)}).`
        : paymentItems.some((item) => Number(item.newAdjusted || 0) < 0 || paymentItemBalance(item) < 0) ? "Now Adjust cannot be negative or more than the bill balance."
        : "";
      if (problem) {
        alert(problem);
        return;
      }
      const payload = {
        vDate: paymentFormData.vDate, vNo: paymentFormData.vNo, vSeries: paymentFormData.vSeries.trim(),
        partyCode: paymentFormData.partyCode, partyName: paymentFormData.partyName, bankCash: paymentFormData.bankCash,
        amount, narr: paymentFormData.narr, chqNo: paymentFormData.chqNo, chqDate: paymentFormData.chqDate,
        clearingDate: paymentFormData.clearingDate, partyBankName: paymentFormData.partyBankName, bankAccountNo: paymentFormData.bankAccountNo,
        adjustments: adjustments.map((row) => ({ accountCode: row.accountCode, amount: Number(row.amount), drCr: row.drCr })),
        allocations: paymentItems.filter((item) => Number(item.newAdjusted) > 0).map((item) => ({
          ...(item.openingTransactionId ? { openingTransactionId: item.openingTransactionId } : { purchaseId: item.purchaseId }),
          trn: item.trn, trnSeries: item.trnSeries, voucherNo: item.voucherNo,
          amount: item.amount, previouslyAdjusted: item.previouslyAdjusted, allocatedAmount: Number(item.newAdjusted),
        })),
      };
      try {
        const response = await secureFetch(
          `${API_URL}/transaction/payment${editPaymentId ? `/${editPaymentId}` : ""}`,
          {
            method: editPaymentId ? "PUT" : "POST",
            headers: {
              "Content-Type": "application/json",
              ...(!editPaymentId ? { "Idempotency-Key": paymentIdempotencyKey.current } : {}),
            },
            body: JSON.stringify({ ...payload, ...(editPaymentId ? { expectedUpdatedAt: openedVersion.current } : {}) }),
          }
        );
        const result = await response.json();
        if (!response.ok || result.success === false) throw new Error(result.message || "Payment save failed.");
        const savedPayment = result.data;
        if (editPaymentId) dispatch({ type: "UPDATE_PAYMENT", payload: savedPayment });
        else dispatch({ type: "ADD_PAYMENT", payload: savedPayment });
        alertDone(`Payment ${paymentVoucherLabel(savedPayment || payload)} ${editPaymentId ? "updated" : "saved"}.`);
        resetTransactionFormDirty();
        setEditPaymentId(null);
        paymentIdempotencyKey.current = globalThis.crypto?.randomUUID?.() || `payment-${Date.now()}-${Math.random().toString(36).slice(2)}`;
        resetPaymentForm();
        openTransactionList("Payment");
      } catch (error) {
        alertFailed(error.message || "The payment could not be saved.");
      }
    };

  const editPayment = (payment, { readOnly = false } = {}) => {
    const header = payment.header || payment || {};
    const savedAdjustments = header.adjustments || [];
    paymentBillsRequest.current += 1;
    setEditPaymentId(payment._id || header._id || null);
    openedVersion.current = payment.updatedAt || header.updatedAt || "";
    setPaymentFormData({
      ...createEmptyPaymentForm(),
      vDate: header.vDate || businessDateIST(), vNo: header.vNo || "", vSeries: header.vSeries || "",
      partyCode: header.partyCode || "", partyName: header.partyName || "",
      bankCash: header.bankCash || "", bankCashName: header.bankCashName || header.bankCash || "",
      amount: header.amount ?? header.drAmt ?? "", narr: header.narr || header.narration || "",
      chqNo: header.chqNo || header.chequeNo || "", chqDate: header.chqDate || header.chequeDate || "",
      clearingDate: header.clearingDate || "", partyBankName: header.partyBankName || "", bankAccountNo: header.bankAccountNo || "",
      adjustments: createEmptyPaymentForm().adjustments.map((empty, index) => ({ ...empty, ...(savedAdjustments[index] || {}) })),
    });
    const items = (payment.allocations || payment.items || []).map((item, index) => ({
      id: item.openingTransactionId || item.purchaseId || `saved-${index}`,
      openingTransactionId: item.openingTransactionId || "", purchaseId: item.purchaseId || "",
      trn: item.trn || "PUR", trnSeries: item.trnSeries || "", voucherNo: item.voucherNo || "", amount: Number(item.amount || 0),
      previouslyAdjusted: Number(item.previouslyAdjusted ?? item.adjustedAmt ?? 0), newAdjusted: item.allocatedAmount ?? item.newAdjusted ?? "",
    }));
    setPaymentItems(items);
    setPaymentBills({ status: "ready", message: "" });
    if (!readOnly && header.partyCode) loadPaymentBills(header.partyCode, items);
  };

  const deletePayment = async (payment) => {
    const id = typeof payment === "string" ? payment : payment?._id || payment?.header?._id;
    if (!id) {
      alert("This legacy local payment cannot be cancelled on the server.");
      return;
    }
    const reason = await appPrompt({ title: "Cancel Payment", message: "Enter payment cancellation reason:" });
    if (reason === null) return;
    if (!reason.trim()) {
      alert("Cancellation reason is required.");
      return;
    }
    try {
      const response = await secureFetch(`${API_URL}/transaction/payment/${id}`, {
        method: "DELETE", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ reason }),
      });
      const result = await response.json();
      if (!response.ok || result.success === false) throw new Error(result.message || "Payment cancellation failed.");
      dispatch({ type: "DELETE_PAYMENT", payload: id });
      paymentList.reload();
      alertDone(`Payment ${paymentVoucherLabel(payment?.header || payment || {})} cancelled.`);
    } catch (error) {
      alertFailed(error.message || "The payment could not be cancelled.");
    }
  };
  const resetPaymentForm = () => {
    paymentBillsRequest.current += 1;
    setPaymentFormData(createEmptyPaymentForm());
    setPaymentItems([]);
    setPaymentBills({ status: "idle", message: "" });
    // Asks for the next number again even when the form is already open.
    setPaymentEntryKey((key) => key + 1);
  };

  // =========================
  // CHEQUE BOUNCE FUNCTIONS
  // =========================
  // The cheque is identified by its receipt. One number can belong to several
  // customers or banks, so the operator picks from what the server found.
  const [bounceCheques, setBounceCheques] = useState({ number: "", rows: [], status: "idle", message: "" });
  const bounceChequeRequest = useRef(0);
  const noBounceCheque = { partyName: "", partyId: "", chequeDate: "", chequeAmt: "", clearingDate: "", receiptNo: "", recNo: "", recSeries: "", receiptId: "", bankName: "", totalAmt: "" };
  const chooseBounceCheque = (row) => {
    setBounceCheques((previous) => ({ ...previous, rows: [], status: "chosen", message: "" }));
    setChequeBounceFormData((previous) => ({
      ...previous,
      partyName: row.partyName, partyId: row.partyCode, chequeNo: row.chequeNo, chequeDate: row.chequeDate, clearingDate: row.clearingDate,
      // The whole cheque is returned, including any amount not adjusted to a bill.
      chequeAmt: Number(row.chequeAmt || 0).toFixed(2), receiptNo: row.receiptNo, recNo: row.receiptNo, recSeries: row.receiptSeries, receiptId: row.receiptId, bankName: row.bankName,
      totalAmt: calculateChequeBounceTotal(row.chequeAmt, previous.chqBounceCharges),
    }));
  };
  const chequeStateText = (status) => ({ HELD: "In hand, not presented", DRAFT_DOCKET: "In a docket not yet presented", PRESENTED: "Presented", CLEARED: "Cleared", BOUNCED: "Already returned", LEGACY_UNVERIFIED: "Not verified", CANCELLED: "Cancelled" }[status] || status || "Not verified");
  const canBounceCheque = (row) => BOUNCEABLE.includes(row.status);
  const findBounceCheque = async () => {
    const number = String(chequeBounceFormData.chequeNo || "").trim();
    if (!number || chequeBounceFormData.receiptId || editChequeBounceId || isFormReadOnly) return;
    if (bounceCheques.number === number && ["loading", "ready"].includes(bounceCheques.status)) return;
    const request = ++bounceChequeRequest.current;
    setBounceCheques({ number, rows: [], status: "loading", message: "Searching..." });
    try {
      const response = await secureFetch(`${API_URL}/transaction/cheque-bounce/cheques?${new URLSearchParams({ chequeNo: number })}`);
      const result = await response.json();
      if (request !== bounceChequeRequest.current) return;
      if (!response.ok || !result.success) throw new Error(result.message || "The cheque could not be searched.");
      const rows = result.data || [];
      if (!rows.length) return setBounceCheques({ number, rows, status: "none", message: `No receipt has cheque number ${number}. Check the number.` });
      if (rows.length === 1 && canBounceCheque(rows[0])) return chooseBounceCheque(rows[0]);
      setBounceCheques({ number, rows, status: "ready", message: rows.some(canBounceCheque) ? "Choose the cheque the bank returned." : "This cheque cannot be returned in its present state. Present its PDC docket to the bank first." });
    } catch (error) {
      if (request === bounceChequeRequest.current) setBounceCheques({ number, rows: [], status: "error", message: error.message || "The cheque could not be searched." });
    }
  };

  const calculateChequeBounceTotal = (chequeAmt, charges) => {
    return (
      (Number(chequeAmt) || 0) +
      (Number(charges) || 0)
    ).toFixed(2);
  };

const handleSeriesChange =
  async (event) => {
    const series = String(
      event.target.value || ""
    )
      .toUpperCase()
      .trim();

    localStorage.setItem(
      "chequeBounceSeries",
      series
    );

    setCurrentSeries(series);

    setChequeBounceFormData(
      (previous) => ({
        ...previous,

        trnSeries:
          series,

        trnNo: "",
        chqBounceNo: "",

        isAutoGenerated:
          false,
      })
    );

    if (!series) {
      return;
    }

    /*
     * Auto Voucher No OFF:
     * Do not call next-number API.
     */
    if (autoVoucherNo !== true) {
      return;
    }

    await loadNextChequeBounceNo(
      series
    );
  };

  const handleChequeBounceInput = (e) => {
    const { name, value } = e.target;

    let updatedData = {
      ...chequeBounceFormData,
      [name]: value
    };

    // Another number is another cheque: nothing of the earlier one may stay.
    if (name === "chequeNo") {
      bounceChequeRequest.current += 1;
      updatedData = { ...updatedData, ...noBounceCheque };
      setBounceCheques({ number: "", rows: [], status: "idle", message: "" });
    }

    updatedData.totalAmt = updatedData.receiptId || editChequeBounceId ? calculateChequeBounceTotal(
      updatedData.chequeAmt,
      updatedData.chqBounceCharges
    ) : "";

    setChequeBounceFormData(updatedData);
  };

const saveChequeBounce =
  async () => {
    const chequeBounceNumber =
      requireVoucherNumber(
        chequeBounceFormData
          .chqBounceNo ||
        chequeBounceFormData.trnNo,

        "Cheque Bounce"
      );

    if (!chequeBounceNumber) {
      return;
    }

    const numericTrnNo =
      Number(
        chequeBounceNumber
      );

    const transactionSeries =
      String(
        chequeBounceFormData
          .trnSeries || ""
      )
        .trim()
        .toUpperCase();

    const distributorId =
      String(
        localStorage.getItem(
          "distributorId"
        ) || ""
      ).trim();

    const firmId =
      String(
        localStorage.getItem(
          "firmId"
        ) || ""
      ).trim();

    if (!transactionSeries) {
      alert(
        "Enter Transaction Series"
      );
      return;
    }

    if (
      !Number.isFinite(
        numericTrnNo
      ) ||
      numericTrnNo <= 0
    ) {
      alert(
        "Enter a valid Transaction Number"
      );
      return;
    }

    if (
      !String(
        chequeBounceFormData
          .chequeNo || ""
      ).trim()
    ) {
      alert(
        "Enter Cheque Number"
      );
      return;
    }

    if (!editChequeBounceId && !chequeBounceFormData.receiptId) {
      findBounceCheque();
      alert("Choose the returned cheque first: enter its number and pick it from the list.");
      return;
    }

    if (!editChequeBounceId && !String(chequeBounceFormData.narration || "").trim()) {
      alert("Enter the bank's return reason in Narration.");
      return;
    }

    if (
      !distributorId ||
      !firmId
    ) {
      alert(
        "Distributor ID or Firm ID is missing."
      );
      return;
    }

    const payload = {
      ...chequeBounceFormData,

      trnSeries:
        transactionSeries,

      trnNo:
        chequeBounceNumber,

      chqBounceNo:
        String(
          numericTrnNo
        ),

      isAutoGenerated:
        autoVoucherNo === true,

      chqBounceCharges:
        Number(
          chequeBounceFormData
            .chqBounceCharges
        ) || 0,

      chequeAmt:
        Number(
          chequeBounceFormData
            .chequeAmt
        ) || 0,

      totalAmt:
        Number(
          chequeBounceFormData
            .totalAmt
        ) || 0,

      distributorId,
      firmId,
    };

   // AFTER
    const isEditingChequeBounce = Boolean(editChequeBounceId);

    const requestUrl = isEditingChequeBounce
      ? `${API_URL}/transaction/cheque-bounce/${encodeURIComponent(editChequeBounceId)}`
      : `${API_URL}/transaction/cheque-bounce`;

    try {
      const response =
        await secureFetch(
          requestUrl,
          {
            method: isEditingChequeBounce ? "PUT" : "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(payload),
          }
        );

      const result = await response.json();

      if (!response.ok || result.success === false) {
        throw new Error(
          result.message ||
          (isEditingChequeBounce ? "Cheque Bounce Update Failed" : "Cheque Bounce Save Failed")
        );
      }

      const savedBounce = result.data?.bounce || result.data || {};
      alertDone(`Cheque Bounce ${voucherLabel(savedBounce.trnSeries || transactionSeries, savedBounce.chqBounceNo || savedBounce.trnNo || chequeBounceNumber)} saved. The bills of receipt ${voucherLabel(chequeBounceFormData.recSeries, chequeBounceFormData.receiptNo)} are outstanding again.`);

      await loadChequeBounces();

      await loadChequeBounceList({
        page: 1,

        limit:
          chequeBounceListRowsPerPage,

        search:
          chequeBounceListSearchDebounced,

        filters:
          chequeBounceAppliedFilters,
      });

      setChequeBounceListCurrentPage(
        1
      );

      resetTransactionFormDirty();
      await resetChequeBounceForm();

      openTransactionList(
        "Cheque Bounce"
      );
    } catch (error) {
      console.error(
        "Cheque Bounce save error:",
        error
      );

      // A refusal can contain words such as "presented" or "updated", so it is
      // never passed through the success wording check.
      appAlert({
        type: "error",
        title: "Cheque Bounce Not Saved",
        message: error.message || "Cheque Bounce Save Failed",
        confirmText: "OK",
      });
    }
  };

  const loadNextChequeBounceNo = async (
    requestedSeries = ""
  ) => {
    if (autoVoucherNo !== true) {
  return;
}
    const savedSeries = String(
      requestedSeries ||
      currentSeries ||
      localStorage.getItem(
        "chequeBounceSeries"
      ) ||
      ""
    )
      .toUpperCase()
      .trim();

    /*
     * First-time user has not entered any series yet.
     */
    if (!savedSeries) {
      setChequeBounceFormData((previous) => ({
        ...previous,
        trnSeries: "",
        trnNo: "",
        chqBounceNo: "",
        isAutoGenerated: false,
      }));

      return;
    }

    try {
      const distributorId =
        localStorage.getItem("distributorId") || "";

      const firmId =
        localStorage.getItem("firmId") || "";

      const params = new URLSearchParams({
        distributorId,
        firmId,
      });

      const response = await fetch(
        `${API_URL}/transaction/cheque-bounce-next-no/${encodeURIComponent(
          savedSeries
        )}?${params.toString()}`
      );

      const result = await response.json();

      if (!response.ok || result.success === false) {
        throw new Error(
          result.message ||
          "Unable to load next Cheque Bounce number."
        );
      }

      const nextNo =
        Number(result.nextNo) || 1;

      setCurrentSeries(savedSeries);

      localStorage.setItem(
        "chequeBounceSeries",
        savedSeries
      );

      setChequeBounceFormData((previous) => ({
        ...previous,
        trnSeries: savedSeries,
        trnNo: nextNo,

        /*
         * Show number only.
         * Series is already shown in its own column.
         */
        chqBounceNo: String(nextNo),

        isAutoGenerated: true,
      }));
    } catch (error) {
      console.error(
        "Load next Cheque Bounce number error:",
        error
      );
    }
  };
  const getNextChequeBounceNo = () => {
    return (state.chequeBounces?.length || 0) + 1;
  };
  const resetChequeBounceForm = async () => {
    const savedSeries = String(
      currentSeries ||
      localStorage.getItem(
        "chequeBounceSeries"
      ) ||
      ""
    )
      .toUpperCase()
      .trim();

    setEditChequeBounceId(null);
    bounceChequeRequest.current += 1;
    setBounceCheques({ number: "", rows: [], status: "idle", message: "" });

    setChequeBounceFormData({
      chqBounceDate:
        businessDateIST(),

      /*
       * Preserve the last series.
       */
      trnSeries: savedSeries,

      /*
       * These will be filled by
       * loadNextChequeBounceNo().
       */
      trnNo: "",
      chqBounceNo: "",
      isAutoGenerated: false,

      narration: "",
      partyName: "",
      chqBounceCharges: "0.00",
      chequeNo: "",
      chequeDate: "",
      chequeAmt: "",
      clearingDate: "",
      receiptNo: "",
      bankName: "",
      totalAmt: "",
    });

   if (
  autoVoucherNo === true &&
  savedSeries
) {
  await loadNextChequeBounceNo(
    savedSeries
  );
}
  };
  const editChequeBounce = (chequeBounce, { readOnly = false } = {}) => {
    const series = String(
      chequeBounce.trnSeries || ""
    )
      .trim()
      .toUpperCase();

    const numberOnly =
      Number(
        chequeBounce.trnNo ||
        String(
          chequeBounce.chqBounceNo || ""
        ).replace(/\D/g, "")
      ) || "";

    setEditChequeBounceId(
      chequeBounce._id ||
      chequeBounce.id
    );

    setChequeBounceFormData({
      chqBounceDate:
        chequeBounce.chqBounceDate ||
        chequeBounce.trndate ||
        businessDateIST(),

      trnSeries: series,
      trnNo: numberOnly,
      chqBounceNo: String(numberOnly),

      isAutoGenerated: true,

      narration:
        chequeBounce.narration || "",

      partyName:
        chequeBounce.partyName ||
        chequeBounce.accountNameDr ||
        "",

      chqBounceCharges:
        chequeBounce.chqBounceCharges ||
        "0.00",

      chequeNo:
        chequeBounce.chequeNo || "",

      chequeDate:
        chequeBounce.chequeDate || "",

      chequeAmt:
        chequeBounce.chequeAmt || "",

      clearingDate:
        chequeBounce.clearingDate || "",

      receiptNo:
        chequeBounce.receiptNo ||
        chequeBounce.recNo ||
        "",

      recNo:
        chequeBounce.recNo ||
        chequeBounce.receiptNo ||
        "",

      recSeries:
        chequeBounce.recSeries ||
        "REC",

      bankName:
        chequeBounce.bankName ||
        chequeBounce.accountNameCr ||
        "",

      totalAmt:
        chequeBounce.totalAmt || "",
    });

    if (series) {
      setCurrentSeries(series);

      localStorage.setItem(
        "chequeBounceSeries",
        series
      );
    }

    openTransactionEntry(
      "Cheque Bounce",
      { readOnly }
    );
  };

  // Undoes a bounce entered by mistake. The voucher and its history stay.
  const reverseChequeBounce = async (bounce) => {
    const label = voucherLabel(bounce.trnSeries, bounce.chqBounceNo || bounce.trnNo);
    const reason = await appPrompt({
      title: "Reverse Cheque Bounce",
      message: `Reverse bounce ${label} of cheque ${bounce.chequeNo} (${bounce.partyName}) only if the bank did not return it. The cheque becomes presented again and its receipt settles the same bills again.\n\nEnter the reason (at least 5 characters).`,
      confirmText: "Reverse Bounce",
    });
    if (reason === null) return;
    if (reason.trim().length < 5) return alert("Enter a reason of at least 5 characters.");
    try {
      const response = await secureFetch(`${API_URL}/transaction/cheque-bounce/${encodeURIComponent(bounce._id || bounce.id)}/reverse`, {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ reason: reason.trim() }),
      });
      const result = await response.json().catch(() => ({}));
      if (!response.ok || result.success === false) throw new Error(result.message || "The bounce could not be reversed.");
      await loadChequeBounceList();
      alertDone(`Cheque Bounce ${label} reversed. The cheque is presented again.`);
    } catch (error) {
      alertFailed(error.offline ? "The server did not answer, so it is not known whether the bounce was reversed. Refresh the list before trying again." : error.message);
    }
  };
  // =========================
  // PDC DOCKET FUNCTIONS
  // =========================
  const handlePDCDocketInput = (
    event
  ) => {
    const { name, value } =
      event.target;

    const normalizeValue = (
      input
    ) =>
      String(input ?? "")
        .trim()
        .toLowerCase();

    const updatedData = {
      ...pdcDocketFormData,
      [name]: value
    };
    pdcDocketClearingDateRef.current = updatedData.clearingDate || "";

    if (
      name === "houseBank"
    ) {
      const selectedBank =
        (
          pdcDocketBanks || []
        ).find(
          (account) =>
            normalizeValue(
              getBankAccountName(
                account
              )
            ) ===
            normalizeValue(value)
        );

      const selectedBankName =
        getBankAccountName(
          selectedBank || {}
        ) || value;

      updatedData.houseBank =
        selectedBankName;

      updatedData.bankName =
        selectedBankName;

      updatedData.houseBankName =
        selectedBankName;

      updatedData.houseBankId =
        selectedBank?._id ||
        selectedBank?.id ||
        selectedBank?.accountId ||
        selectedBank?.SysAcCode ||
        selectedBank?.sysAcCode ||
        "";
    }

    setPDCDocketFormData(
      updatedData
    );

    if (name === "clearingDate") {
      // The clearing date is copied onto already loaded rows. It does not
      // change which cheque is eligible, so do not run another lookup.
      setPDCDocketItems((previousRows) =>
        previousRows.map((row) => ({ ...row, clearingDate: value }))
      );
      return;
    }

    if (["houseBank", "fromDate", "toDate", "clearingType"].includes(name)) {
      // A short debounce stops a request for every intermediate date/bank
      // change. The explicit Load Cheques button remains immediate.
      loadPDCDocketGrid(updatedData, { debounced: true });
    }
  };
  const savePDCDocket =
    async () => {
      try {
        if (pdcSaveInFlight.current) return;
        const docketNumber =
  requireVoucherNumber(
    pdcDocketFormData.docVNo,
    "PDC Docket"
  );

if (!docketNumber) {
  return;
}
        const selectedCheques =
          pdcDocketItems.filter(
            (item) =>
              item.selected === true
          );

        if (selectedCheques.length === 0) {
          alert(
            "Please select at least one cheque for the PDC Docket."
          );

          return;
        }

        const selectedTotalAmount =
          selectedCheques.reduce(
            (total, cheque) =>
              total +
              (Number(cheque.amount) || 0),
            0
          );
       const distributorId =
  String(
    localStorage.getItem(
      "distributorId"
    ) || ""
  ).trim();

const firmId =
  String(
    localStorage.getItem(
      "firmId"
    ) || ""
  ).trim();

if (
  !distributorId ||
  !firmId
) {
  alert(
    "Distributor ID or Firm ID is missing."
  );

  return;
}

const payload = {
  ...pdcDocketFormData,

  /*
   * Always send validated voucher number.
   */
  docVNo:
    docketNumber,

  docSeries:
    String(
      pdcDocketFormData.docSeries ||
      "PDC"
    )
      .trim()
      .toUpperCase(),

  distributorId,
  firmId,

  totalCheques:
    selectedCheques.length,

  totalAmount:
    Number(
      selectedTotalAmount.toFixed(2)
    ),

  cheques:
    selectedCheques.map(
      (cheque, index) => {
        const {
          selected,
          ...chequeData
        } = cheque;

        return {
          ...chequeData,

          srNo:
            index + 1,

          amount:
            Number(
              chequeData.amount
            ) || 0,
        };
      }
    ),
};

        console.log(
          "PDC SAVE =",
          payload
        );

       const url = editPDCDocketId
  ? `${API_URL}/transaction/pdc-docket/${editPDCDocketId}`
  : `${API_URL}/transaction/pdc-docket`;

const method = editPDCDocketId
  ? "PUT"
  : "POST";

pdcSaveInFlight.current = true;
setPdcSaving(true);

const response = await secureFetch(url, {
  method,

  headers: {
    "Content-Type": "application/json",
    ...(!editPDCDocketId ? { "Idempotency-Key": pdcRequestKey.current } : {}),
  },

  body: JSON.stringify({ ...payload, ...(editPDCDocketId ? { expectedUpdatedAt: openedVersion.current } : {}) }),
});

        const result =
          await response.json();

        if (
          !response.ok ||
          result.success === false
        ) {
          throw new Error(
            result.message ||
            "PDC Docket save failed."
          );
        }

        alertDone(`PDC Docket ${voucherLabel(result.data?.docSeries || payload.docSeries, result.data?.docVNo || docketNumber)} ${editPDCDocketId ? "updated" : "saved"} with ${selectedCheques.length} cheque(s).`);
        resetTransactionFormDirty();

        await loadPDCDockets();

        setPDCDocketListCurrentPage(
          1
        );

        await loadPDCDocketList({
          page: 1,

          limit:
            pdcDocketListRowsPerPage,

          search:
            pdcDocketListSearchDebounced,

          filters:
            pdcDocketAppliedFilters,
        });
        setEditPDCDocketId(null);

        resetPDCDocketForm();

        openTransactionList(
          "PDC Docket"
        );
      } catch (error) {
        console.error(
          "PDC Docket save error:",
          error
        );

        window.setTimeout(() => alertFailed(error.message || "The PDC Docket could not be saved."), 0);
      } finally {
        pdcSaveInFlight.current = false;
        setPdcSaving(false);
      }
    };
  const loadPDCDockets = async (shouldApply = () => true) => {

    try {

      const response = await secureFetch(
        `${API_URL}/transaction/pdc-docket`
      );

      const result = await response.json();
      if (
        !response.ok ||
        result.success === false
      ) {
        throw new Error(
          result.message ||
          "PDC Docket save failed."
        );
      }

      if (result.success && shouldApply()) {

        dispatch({
          type: "SET_PDC_DOCKETS",
          payload: result.data
        });

      }

    } catch (err) {

      console.log(err);

    }

  };
  /* =========================================================
   LOAD PDC DOCKET PAGINATED LIST

   This function is separate from loadPDCDockets().
   It is used only for the PDC Docket list screen.
   ========================================================= */

  const loadPDCDocketList = useCallback(
    async ({
      page =
      pdcDocketListCurrentPage,

      limit =
      pdcDocketListRowsPerPage,

      search =
      pdcDocketListSearchDebounced,

      filters =
      pdcDocketAppliedFilters,
    } = {}) => {
      const requestId = ++paginatedListRequestRef.current["PDC Docket"];
      try {
        const distributorId =
          localStorage.getItem(
            "distributorId"
          );

        const firmId =
          localStorage.getItem(
            "firmId"
          );

        if (
          !distributorId ||
          !firmId
        ) {
          dispatch({
            type:
              "SET_PDC_DOCKETS",
            payload: [],
          });

          setPDCDocketListTotalRecords(
            0
          );

          setPDCDocketListTotalPages(
            1
          );

          setPDCDocketListStartRecord(
            0
          );

          setPDCDocketListEndRecord(
            0
          );

          return [];
        }

        setPDCDocketListLoading(
          true
        );

        const requestedPage =
          Number(page) > 0
            ? Number(page)
            : 1;

        const requestedLimit =
          Number(limit) > 0
            ? Number(limit)
            : 10;

        const query =
          new URLSearchParams({
            distributorId:
              String(distributorId),

            firmId:
              String(firmId),

            page:
              String(requestedPage),

            limit:
              String(requestedLimit),
          });

        const cleanSearch =
          String(
            search || ""
          ).trim();

        const appliedFilters =
          filters || {};

        const appendFilter = (
          key,
          value
        ) => {
          const cleanValue =
            String(
              value ?? ""
            ).trim();

          if (cleanValue) {
            query.set(
              key,
              cleanValue
            );
          }
        };

        appendFilter(
          "search",
          cleanSearch
        );

        appendFilter(
          "fromDepositDate",
          appliedFilters.fromDepositDate
        );

        appendFilter(
          "toDepositDate",
          appliedFilters.toDepositDate
        );

        appendFilter(
          "houseBank",
          appliedFilters.houseBank
        );

        appendFilter(
          "pdcType",
          appliedFilters.pdcType
        );

        appendFilter(
          "docketNo",
          appliedFilters.docketNo
        );
        appendFilter("status", appliedFilters.status);

        const response =
          await secureFetch(
            `${API_URL}/transaction/pdc-docket/list?${query.toString()}`
          );

        const result =
          await response.json();

        if (
          !response.ok ||
          result.success === false
        ) {
          throw new Error(
            result.message ||
            "Failed to load PDC Docket list."
          );
        }

        if (
          requestId !== paginatedListRequestRef.current["PDC Docket"] ||
          activeTransactionRef.current !== "PDC Docket"
        ) return [];

        const rawRecords =
          Array.isArray(
            result.records
          )
            ? result.records
            : Array.isArray(
              result.data
            )
              ? result.data
              : [];

        /*
         * Preserve all original PDC fields.
         * Only add safe ID aliases.
         */
        const mappedRecords =
          rawRecords.map(
            (record) => ({
              ...record,

              id:
                record._id ||
                record.id,

              _id:
                record._id ||
                record.id,

              originalItem:
                record,
            })
          );

        dispatch({
          type:
            "SET_PDC_DOCKETS",
          payload:
            mappedRecords,
        });

        const pagination =
          result.pagination || {};

        const returnedPage =
          Number(
            pagination.currentPage ||
            pagination.page ||
            requestedPage
          ) || 1;

        const returnedLimit =
          Number(
            pagination.limit ||
            requestedLimit
          ) || 10;

        const returnedTotalPages =
          Math.max(
            Number(
              pagination.totalPages ||
              1
            ),
            1
          );

        setPDCDocketListCurrentPage(
          returnedPage
        );

        setPDCDocketListRowsPerPage(
          returnedLimit
        );

        setPDCDocketListTotalRecords(
          Number(
            pagination.totalRecords ||
            0
          )
        );

        setPDCDocketListTotalPages(
          returnedTotalPages
        );

        setPDCDocketListStartRecord(
          Number(
            pagination.startRecord ||
            0
          )
        );

        setPDCDocketListEndRecord(
          Number(
            pagination.endRecord ||
            0
          )
        );

        return mappedRecords;
      } catch (error) {
        if (
          requestId !== paginatedListRequestRef.current["PDC Docket"] ||
          activeTransactionRef.current !== "PDC Docket"
        ) return [];
        console.error(
          "PDC Docket list load error:",
          error
        );

        dispatch({
          type:
            "SET_PDC_DOCKETS",
          payload: [],
        });

        setPDCDocketListTotalRecords(
          0
        );

        setPDCDocketListTotalPages(
          1
        );

        setPDCDocketListStartRecord(
          0
        );

        setPDCDocketListEndRecord(
          0
        );

        alertFailed(
          error.message ||
          "Unable to load PDC Docket list."
        );

        return [];
      } finally {
        setPDCDocketListLoading(
          false
        );
      }
    },
    [
      dispatch,
      pdcDocketListCurrentPage,
      pdcDocketListRowsPerPage,
      pdcDocketListSearchDebounced,
      pdcDocketAppliedFilters,
    ]
  );
  /* =========================================================
     PDC DOCKET SEARCH DEBOUNCE
     ========================================================= */

  useEffect(() => {
    const timer =
      window.setTimeout(() => {
        setPDCDocketListSearchDebounced(
          String(
            pdcDocketListSearch ||
            ""
          ).trim()
        );

        setPDCDocketListCurrentPage(
          1
        );
      }, 400);

    return () => {
      window.clearTimeout(
        timer
      );
    };
  }, [pdcDocketListSearch]);

  /* =========================================================
     LOAD PDC DOCKET LIST WHEN PAGE, LIMIT,
     SEARCH OR APPLIED FILTERS CHANGE
     ========================================================= */

  useEffect(() => {
    const pdcDocketListIsOpen =
      activeTransaction ===
      "PDC Docket" &&
      !transactionFormMode?.[
      "PDC Docket"
      ];

    if (!pdcDocketListIsOpen) {
      return;
    }

    loadPDCDocketList({
      page:
        pdcDocketListCurrentPage,

      limit:
        pdcDocketListRowsPerPage,

      search:
        pdcDocketListSearchDebounced,

      filters:
        pdcDocketAppliedFilters,
    });
  }, [
    activeTransaction,
    transactionFormMode?.[
    "PDC Docket"
    ],
    pdcDocketListCurrentPage,
    pdcDocketListRowsPerPage,
    pdcDocketListSearchDebounced,
    pdcDocketAppliedFilters,
    loadPDCDocketList,
  ]);

  /* =========================================================
   LOAD CONTRA PAGINATED LIST

   Used only by the Contra list screen.
   ========================================================= */

  const [contraExporting, setContraExporting] = useState(false);
  // Exports every voucher of the applied search and filters, not only this page.
  const exportContraList = async (write) => {
    setContraExporting(true);
    try {
      const vouchers = new Map();
      for (let page = 1, totalPages = 1; page <= totalPages; page += 1) {
        const query = new URLSearchParams({
          distributorId: localStorage.getItem("distributorId") || "", firmId: localStorage.getItem("firmId") || "", page: String(page), limit: "100",
        });
        const filters = { search: contraListSearchDebounced, ...contraAppliedFilters };
        for (const name of ["search", "fromDate", "toDate", "transactionType", "voucherNo", "narration", "status"]) {
          const value = String(filters[name] ?? "").trim();
          if (value) query.set(name, value);
        }
        const response = await secureFetch(`${API_URL}/transaction/contra/list?${query}`);
        const result = await response.json();
        if (!response.ok || result.success === false) throw new Error(result.message || "Contra list request failed.");
        for (const row of result.records || []) vouchers.set(String(row._id), row);
        totalPages = Number(result.pagination?.totalPages) || 1;
      }
      if (!vouchers.size) {
        alert("There are no contra vouchers to export for the current filters.");
        return;
      }
      await write([...vouchers.values()], businessDateIST(), localStorage.getItem("firmName") || "");
    } catch (error) {
      console.error("Contra export error:", error);
      alertFailed("The contra list could not be exported. Please try again.");
    } finally {
      setContraExporting(false);
    }
  };

  const loadContraList = useCallback(
    async ({
      page =
      contraListCurrentPage,

      limit =
      contraListRowsPerPage,

      search =
      contraListSearchDebounced,

      filters =
      contraAppliedFilters,
    } = {}) => {
      const requestId = ++paginatedListRequestRef.current.Contra;
      try {
        const distributorId =
          localStorage.getItem(
            "distributorId"
          );

        const firmId =
          localStorage.getItem(
            "firmId"
          );

        if (
          !distributorId ||
          !firmId
        ) {
          dispatch({
            type: "SET_CONTRA",
            payload: [],
          });

          setContraListTotalRecords(
            0
          );

          setContraListTotalPages(
            1
          );

          setContraListStartRecord(
            0
          );

          setContraListEndRecord(
            0
          );

          return [];
        }

        setContraListLoading(
          true
        );

        const requestedPage =
          Number(page) > 0
            ? Number(page)
            : 1;

        const requestedLimit =
          Number(limit) > 0
            ? Number(limit)
            : 10;

        const query =
          new URLSearchParams({
            distributorId:
              String(
                distributorId
              ),

            firmId:
              String(
                firmId
              ),

            page:
              String(
                requestedPage
              ),

            limit:
              String(
                requestedLimit
              ),
          });

        const appendQueryValue = (
          key,
          value
        ) => {
          const cleanValue =
            String(
              value ?? ""
            ).trim();

          if (cleanValue) {
            query.set(
              key,
              cleanValue
            );
          }
        };

        appendQueryValue(
          "search",
          search
        );

        appendQueryValue(
          "fromDate",
          filters?.fromDate
        );

        appendQueryValue(
          "toDate",
          filters?.toDate
        );

        appendQueryValue(
          "transactionType",
          filters?.transactionType
        );

        appendQueryValue(
          "voucherNo",
          filters?.voucherNo
        );

        appendQueryValue(
          "narration",
          filters?.narration
        );
        appendQueryValue("status", filters?.status);

        const response =
          await secureFetch(
            `${API_URL}/transaction/contra/list?${query.toString()}`
          );

        const result =
          await response.json();

        if (
          !response.ok ||
          result.success === false
        ) {
          throw new Error(
            result.message ||
            "Failed to load Contra list."
          );
        }

        if (
          requestId !== paginatedListRequestRef.current.Contra ||
          activeTransactionRef.current !== "Contra"
        ) return [];

        const rawRecords =
          Array.isArray(
            result.records
          )
            ? result.records
            : Array.isArray(
              result.data
            )
              ? result.data
              : [];

        const mappedRecords =
          rawRecords.map(
            (record) => ({
              ...record,

              id:
                record._id ||
                record.id,

              _id:
                record._id ||
                record.id,

              originalItem:
                record,
            })
          );

        dispatch({
          type: "SET_CONTRA",
          payload:
            mappedRecords,
        });

        const pagination =
          result.pagination || {};

        const returnedPage =
          Number(
            pagination.currentPage ||
            pagination.page ||
            requestedPage
          ) || 1;

        const returnedLimit =
          Number(
            pagination.limit ||
            requestedLimit
          ) || 10;

        const returnedTotalPages =
          Math.max(
            Number(
              pagination.totalPages ||
              1
            ),
            1
          );

        setContraListCurrentPage(
          returnedPage
        );

        setContraListRowsPerPage(
          returnedLimit
        );

        setContraListTotalRecords(
          Number(
            pagination.totalRecords ||
            0
          )
        );

        setContraListTotalPages(
          returnedTotalPages
        );

        setContraListStartRecord(
          Number(
            pagination.startRecord ||
            0
          )
        );

        setContraListEndRecord(
          Number(
            pagination.endRecord ||
            0
          )
        );

        return mappedRecords;
      } catch (error) {
        if (
          requestId !== paginatedListRequestRef.current.Contra ||
          activeTransactionRef.current !== "Contra"
        ) return [];
        console.error(
          "Contra list load error:",
          error
        );

        dispatch({
          type: "SET_CONTRA",
          payload: [],
        });

        setContraListTotalRecords(
          0
        );

        setContraListTotalPages(
          1
        );

        setContraListStartRecord(
          0
        );

        setContraListEndRecord(
          0
        );

        alertFailed(
          error.message ||
          "Unable to load Contra list."
        );

        return [];
      } finally {
        setContraListLoading(
          false
        );
      }
    },
    [
      dispatch,
      contraListCurrentPage,
      contraListRowsPerPage,
      contraListSearchDebounced,
      contraAppliedFilters,
    ]
  );
  /* =========================================================
     CONTRA SEARCH DEBOUNCE
     ========================================================= */

  useEffect(() => {
    const timer =
      window.setTimeout(() => {
        setContraListSearchDebounced(
          String(
            contraListSearch ||
            ""
          ).trim()
        );

        setContraListCurrentPage(
          1
        );
      }, 400);

    return () => {
      window.clearTimeout(
        timer
      );
    };
  }, [contraListSearch]);
  /* =========================================================
     LOAD CONTRA LIST WHEN PAGE, LIMIT,
     SEARCH OR FILTERS CHANGE
     ========================================================= */

  useEffect(() => {
    const contraListIsOpen =
      activeTransaction ===
      "Contra" &&
      !transactionFormMode?.[
      "Contra"
      ];

    if (!contraListIsOpen) {
      return;
    }

    loadContraList({
      page:
        contraListCurrentPage,

      limit:
        contraListRowsPerPage,

      search:
        contraListSearchDebounced,

      filters:
        contraAppliedFilters,
    });
  }, [
    activeTransaction,
    transactionFormMode?.[
    "Contra"
    ],
    contraListCurrentPage,
    contraListRowsPerPage,
    contraListSearchDebounced,
    contraAppliedFilters,
    loadContraList,
  ]);

  const resetPDCDocketForm = () => {
  pdcRequestKey.current = newRequestKey("pdc-docket");
  cancelPDCDocketChequeLoad();
  setPDCDocketChequesStatus("idle");
  setPDCDocketChequesMessage("");
  pdcDocketClearingDateRef.current = "";
  setPDCDocketFormData({
    depositDate:
      new Date()
        .toISOString()
        .split("T")[0],

    docSeries: "PDC",

    docVNo:
      autoVoucherNo === true
        ? String(
            (state.pdcDockets?.length ||
              0) + 1
          )
        : "",

    fromDate:
      new Date()
        .toISOString()
        .split("T")[0],

    toDate:
      new Date()
        .toISOString()
        .split("T")[0],

    houseBank: "",
    bankName: "",

    houseBankId: "",
    houseBankName: "",

    narration: "",

    clearingType:
      "SAME BANK",

    clearingDate: "",

    totalAmount: "0.00",
    totalCheques: "0",
  });

  setPDCDocketItems([]);
  setEditPDCDocketId(null);

};

  const editPDCDocket = (
    docket
  ) => {
    pdcDocketClearingDateRef.current = docket.clearingDate || "";
    openedVersion.current = docket.updatedAt || "";
    setEditPDCDocketId(
      docket._id ||
      docket.id ||
      ""
    );

    const existingCheques =
      Array.isArray(
        docket.cheques
      )
        ? docket.cheques.map(
          (cheque, index) => ({
            ...cheque,

            srNo:
              index + 1,

            selected:
              true
          })
        )
        : [];

    const existingTotalAmount =
      existingCheques.reduce(
        (total, cheque) =>
          total +
          (
            Number(
              cheque.amount
            ) || 0
          ),
        0
      );

    setPDCDocketFormData({
      ...docket,

      totalCheques:
        String(
          existingCheques.length
        ),

      totalAmount:
        existingTotalAmount.toFixed(2)
    });

    setPDCDocketItems(
      existingCheques
    );

 setActiveTransaction("PDC Docket");

setTransactionFormMode((prev) => ({
  ...prev,
  "PDC Docket": true,
}));
  };
  const deletePDCDocket =
    async (id) => {
      if (!id) {
        alert(
          "PDC Docket ID was not found."
        );

        return;
      }

      const confirmed =
        await appConfirm({ type: "danger", title: "Delete PDC Docket?", message:
          "Are you sure you want to delete this PDC Docket?"
        });

      if (!confirmed) {
        return;
      }

      try {
        const response =
          await secureFetch(
            `${API_URL}/transaction/pdc-docket/${encodeURIComponent(
              id
            )}`,
            {
              method: "DELETE",
            }
          );

        const result =
          await response.json();

        if (
          !response.ok ||
          result.success === false
        ) {
          throw new Error(
            result.message ||
            "PDC Docket deletion failed."
          );
        }

        /*
         * Work out the final valid page after
         * deleting this record.
         */
        const recordsAfterDelete =
          Math.max(
            pdcDocketListTotalRecords -
            1,
            0
          );

        const pagesAfterDelete =
          Math.max(
            Math.ceil(
              recordsAfterDelete /
              pdcDocketListRowsPerPage
            ),
            1
          );

        const pageAfterDelete =
          Math.min(
            pdcDocketListCurrentPage,
            pagesAfterDelete
          );

        setPDCDocketListCurrentPage(
          pageAfterDelete
        );

        /*
         * Refresh the current backend page.
         */
        await loadPDCDocketList({
          page:
            pageAfterDelete,

          limit:
            pdcDocketListRowsPerPage,

          search:
            pdcDocketListSearchDebounced,

          filters:
            pdcDocketAppliedFilters,
        });

        /*
         * Keep the existing complete PDC data
         * synchronized for other current flows.
         */
        await loadPDCDockets();

        alertDone("PDC Docket cancelled. Its cheques can be put in another docket.");
      } catch (error) {
        console.error(
          "PDC Docket delete error:",
          error
        );

        alertFailed(
          error.message ||
          "Unable to delete PDC Docket."
        );
      }
    };

  const loadNextContraNo = async () => {
    if (autoVoucherNo !== true) {
      return;
    }

    try {
      const distributorId = String(
        localStorage.getItem(
          "distributorId"
        ) || ""
      ).trim();

      const firmId = String(
        localStorage.getItem(
          "firmId"
        ) || ""
      ).trim();

      console.log(
        "Loading Contra number:",
        {
          distributorId,
          firmId
        }
      );

      if (
        !distributorId ||
        !firmId
      ) {
        console.error(
          "Contra number not loaded because distributorId or firmId is missing."
        );

        return;
      }

      const query =
        new URLSearchParams({
          distributorId,
          firmId
        });

      const response = await fetch(
        `${API_URL}/transaction/contra-next-no?${query.toString()}`
      );

      const result =
        await response.json();

      console.log(
        "Contra next-number response:",
        result
      );

      if (
        !response.ok ||
        result.success === false
      ) {
        throw new Error(
          result.message ||
          "Failed to load next Contra number."
        );
      }

      const nextNo =
        Number(result.nextNo) || 1;

      setContraFormData(
        (previous) => ({
          ...previous,
          tranVNo: nextNo
        })
      );
    } catch (error) {
      console.error(
        "Contra next number error:",
        error
      );

      alertFailed(
        error.message ||
        "Unable to generate Contra number."
      );
    }
  };
  // =========================
  // CONTRA FUNCTIONS
  // =========================
  const handleContraInput = (e) => {
    const { name, value } = e.target;
    // The accounts depend on the transaction type, so changing it clears them.
    const accounts = name === "transactionType" && value !== contraFormData.transactionType ? noContraAccounts : {};
    setContraFormData({ ...contraFormData, [name]: value, ...accounts });
  };

  const saveContra =
    async () => {
      try {
        const contraNumber =
          requireVoucherNumber(
            contraFormData.tranVNo,
            "Contra Voucher"
          );

        if (!contraNumber) {
          return;
        }
        const distributorId =
          localStorage.getItem(
            "distributorId"
          ) || "";

        const firmId =
          localStorage.getItem(
            "firmId"
          ) || "";

        if (
          !distributorId ||
          !firmId
        ) {
          alert(
            "Distributor or firm information is missing."
          );

          return;
        }

        const transactionDate =
          String(
            contraFormData.transactionDate ||
            ""
          ).trim();

   const tranVNo =
  Number(
    contraNumber
  );

        const transactionType =
          String(
            contraFormData.transactionType ||
            ""
          ).trim();

        const amount =
          Number(
            contraFormData.amount
          );

        if (!transactionDate) {
          alert(
            "Please select the transaction date."
          );

          return;
        }

        if (
          !Number.isFinite(tranVNo) ||
          tranVNo <= 0
        ) {
          alert(
            "Please enter a valid transaction voucher number."
          );

          return;
        }

        if (!transactionType) {
          alert(
            "Please select the transaction type."
          );

          return;
        }

        if (
          !Number.isFinite(amount) ||
          amount <= 0
        ) {
          alert(
            "Please enter a valid amount."
          );

          return;
        }

        if (!contraFormData.creditAccountCode || !contraFormData.debitAccountCode) {
          alert(`Please select the ${contraFormData.creditAccountCode ? "To" : "From"} account from the list.`);
          return;
        }

        if (contraFormData.creditAccountCode === contraFormData.debitAccountCode) {
          alert("Please select two different accounts.");
          return;
        }

        const payload = {
          ...contraFormData,

          distributorId,
          firmId,

          tranVNo: contraNumber,
          amount,

          transactionDate,
          transactionType,

          narration:
            String(
              contraFormData.narration ||
              ""
            ).trim(),
        };

       const url = editContraId
  ? `${API_URL}/transaction/contra/${editContraId}`
  : `${API_URL}/transaction/contra`;

const method = editContraId
  ? "PUT"
  : "POST";

const response = await secureFetch(url, {
  method,
  headers: {
    "Content-Type": "application/json",
    ...(!editContraId ? { "Idempotency-Key": contraRequestKey.current } : {}),
  },
  body: JSON.stringify({ ...payload, ...(editContraId ? { expectedUpdatedAt: openedVersion.current } : {}) }),
});

        const result =
          await response.json();

        if (
          !response.ok ||
          result.success === false
        ) {
          throw new Error(
            result.message ||
            "Contra save failed."
          );
        }

        alertDone(`Contra Voucher ${result.data?.tranVNo || contraNumber} ${editContraId ? "updated" : "saved"}.`);

        /*
         * Newly saved records are normally shown
         * on the first page because backend sorting
         * is descending.
         */
        setContraListCurrentPage(
          1
        );

        setEditContraId(null);
        resetContraForm();

        openTransactionList(
          "Contra"
        );

        await loadContraList({
          page: 1,

          limit:
            contraListRowsPerPage,

          search:
            contraListSearchDebounced,

          filters:
            contraAppliedFilters,
        });
      } catch (error) {
        console.error(
          "Contra save error:",
          error
        );

        alertFailed(error.message || "The Contra Voucher could not be saved.");
      }
    };


  const resetContraForm = () => {
    contraRequestKey.current = newRequestKey("contra-voucher");
    setContraFormData({
      transactionDate: businessDateIST(), tranVNo: "",
      transactionType: "CASH DEPOSIT", amount: "", narration: "", ...noContraAccounts
    });
    setEditContraId(null);
  };

const editContra = (contra) => {
  if (!contra) {
    return;
  }
  openedVersion.current = contra.updatedAt || "";

  setEditContraId(
    contra._id ||
    contra.id ||
    ""
  );

  setContraFormData({
    transactionDate:
      String(
        contra.transactionDate ||
        contra.vDate ||
        ""
      ).slice(0, 10),

    tranVNo:
      contra.tranVNo ||
      contra.vNo ||
      "",

    transactionType:
      contra.transactionType ||
      contra.type ||
      "CASH DEPOSIT",

    amount:
      contra.amount ?? "",

    narration:
      contra.narration || "",

    creditAccountCode: contra.creditAccountCode || "",
    creditAccountName: contra.creditAccountName || contra.creditAccountCode || "",
    debitAccountCode: contra.debitAccountCode || "",
    debitAccountName: contra.debitAccountName || contra.debitAccountCode || "",
  });

  // DON'T call openTransactionEntry()

  setActiveTransaction("Contra");

  setTransactionFormMode((prev) => ({
    ...prev,
    "Contra": true,
  }));
};

  const deleteContra =
    async (id) => {
      if (!id) {
        alert(
          "Contra record ID was not found."
        );

        return;
      }

      const confirmed =
        await appConfirm({ type: "danger", title: "Delete Contra?", message:
          "Are you sure you want to delete this Contra transaction?"
        });

      if (!confirmed) {
        return;
      }

      try {
        const response =
          await secureFetch(
            `${API_URL}/transaction/contra/${encodeURIComponent(
              id
            )}`,
            {
              method: "DELETE",
            }
          );

        const result =
          await response.json();

        if (
          !response.ok ||
          result.success === false
        ) {
          throw new Error(
            result.message ||
            "Contra deletion failed."
          );
        }

        const recordsAfterDelete =
          Math.max(
            contraListTotalRecords -
            1,
            0
          );

        const pagesAfterDelete =
          Math.max(
            Math.ceil(
              recordsAfterDelete /
              contraListRowsPerPage
            ),
            1
          );

        const pageAfterDelete =
          Math.min(
            contraListCurrentPage,
            pagesAfterDelete
          );

        setContraListCurrentPage(
          pageAfterDelete
        );

        await loadContraList({
          page:
            pageAfterDelete,

          limit:
            contraListRowsPerPage,

          search:
            contraListSearchDebounced,

          filters:
            contraAppliedFilters,
        });

        alertDone(`Contra Voucher ${contraListRows.find((row) => String(row._id || row.id) === String(id))?.tranVNo || ""} cancelled.`);
      } catch (error) {
        console.error(
          "Contra delete error:",
          error
        );

        alertFailed(error.message || "The Contra Voucher could not be cancelled.");
      }
    };

  // =========================
  // COLLECTION VOUCHER FUNCTIONS
  // =========================
  const handleCollectionVoucherInput = (e) => {
    const { name, value } = e.target;

    setCollectionVoucherFormData((prev) => ({
      ...prev,
      [name]: value
    }));

    if (name === "collectionType") {
      replaceCollectionBills(value === "Bill wise" ? getCollectionPendingBills() : []);
    }
  };

  useEffect(() => {
    const chosen = billItems.filter((item) => item.selected);
    const sum = (rows) => roundPaymentAmount(rows.reduce((total, item) => total + (Number(item.collectionAmt) || 0), 0));
    setTotalCollectionAmount(sum(chosen));
    setTotalCashCollection(sum(chosen.filter((item) => /^cash$/i.test(item.receiptMode || ""))));
    setTotalChequeCollection(sum(chosen.filter((item) => /cheque/i.test(item.receiptMode || ""))));
    setTotalBills(chosen.length);
  }, [billItems]);
  const openReceiptFromCollectionBill = (bill) => {
    if (!bill) return;
    if (bill.receiptId) {
      alert(`Receipt ${[bill.recSeries, bill.recVNo].filter(Boolean).join("-")} is already saved for this bill.`);
      return;
    }

    const discount = Number(bill.discount) || 0;
    const receiptAmt = collectionAmountOf(bill);

    const receiptRow = {
      id: Date.now(),
      srNo: 1,
      trnSeries: bill.billSeries,
      trnNo: bill.billNo,
      trnDate: bill.billDate,
      amount: Number(bill.billAmt) || 0,
      adjustAmt: Number(bill.oldCollection) || 0,
      balanceAmt: 0,
      nowAdjust: receiptAmt,
      discount: 0,
      discAmount: discount,
      remark: ""
    };

    // Start from an empty receipt so nothing of an earlier one is carried over.
    resetReceiptForm();
    const receiptDate = collectionVoucherFormData.collectionDate || businessDateIST();
    setReceiptFormData((previous) => ({
      ...previous,
      receiptDate,
      billSeries: bill.billSeries || "",
      billNo: bill.billNo || "",
      partyId: bill.partyCode || "",
      partyName: bill.partyName || "",
      partyCode: bill.partyCode || "",
      salesman: bill.salesmanName || bill.salesmanCode || "",
      salesmanName: bill.salesmanName || bill.salesmanCode || "",
      receiptAmount: receiptAmt
    }));
    if (autoVoucherNo === true) {
      const params = new URLSearchParams({ receiptDate, series: receiptSeriesList.suggested || "" });
      secureFetch(`${API_URL}/receipt/next-no?${params}`)
        .then((response) => response.json())
        .then((result) => {
          if (result.success) setReceiptFormData((previous) => ({ ...previous, rno: String(result.nextReceiptNo) }));
        })
        .catch(() => { /* The server assigns the number when the receipt is saved. */ });
    }
    setReceiptItems([receiptRow]);
    setReceiptSummary({
      totalAdjusted: receiptAmt,
      balanceAmount: 0,
      totalDiscount: discount
    });

    receiptAllocationKept.current = true;
    setCollectionReceiptBillId(bill.id);
    setShowCollectionReceiptModal(true);
  };

  const handleCollectionAmtChange = (bill, e) => {

    e?.preventDefault();
    e?.stopPropagation();

    if (!bill) return;

    openReceiptFromCollectionBill(bill);
  };

  // Discount in the receipt window: amount and discount together never pass
  // the bill's balance.
  const handleCollectionReceiptDiscount = (value) => {
    const row = receiptItems[0];
    if (!row) return;
    const balance = roundPaymentAmount((Number(row.amount) || 0) - (Number(row.adjustAmt) || 0));
    const discount = Math.min(Math.max(Number(value) || 0, 0), balance);
    const receiptAmount = Math.min(Number(receiptFormData.receiptAmount) || 0, roundPaymentAmount(balance - discount));
    const items = [{ ...row, discount: 0, discAmount: discount, nowAdjust: receiptAmount, balanceAmt: roundPaymentAmount(balance - discount - receiptAmount) }];
    setReceiptItems(items);
    calculateReceiptSummary(items);
    setReceiptFormData((previous) => ({ ...previous, receiptAmount }));
  };
  const handleCollectionReceiptAmount = (value) => {
    const row = receiptItems[0];
    if (!row) return;
    const discount = Number(row.discAmount) || 0;
    const open = roundPaymentAmount((Number(row.amount) || 0) - (Number(row.adjustAmt) || 0) - discount);
    const nowAdjust = Math.min(Math.max(Number(value) || 0, 0), open);
    const items = [{ ...row, nowAdjust, balanceAmt: roundPaymentAmount(open - nowAdjust) }];
    setReceiptItems(items);
    calculateReceiptSummary(items);
    setReceiptFormData((previous) => ({ ...previous, receiptAmount: value }));
  };

  const saveCollectionVoucher = async () => {
    try {
      const distributorId =
        localStorage.getItem("distributorId") || "";

      const firmId =
        localStorage.getItem("firmId") || "";

      if (!distributorId || !firmId) {
        alert(
          "Distributor or firm information is missing."
        );
        return;
      }

      const collectionDate = String(
        collectionVoucherFormData.collectionDate || ""
      ).trim();

      const colVNo = Number(
        collectionVoucherFormData.colVNo
      );

      if (!collectionDate) {
        alert(
          "Please select Collection Date."
        );
        return;
      }

      if (
        !Number.isFinite(colVNo) ||
        colVNo <= 0
      ) {
        alert(
          "Please enter a valid Collection Voucher number."
        );
        return;
      }

      const selectedBills = Array.isArray(
        billItems
      )
        ? billItems.filter(
          (bill) =>
            bill.selected ||
            Number(
              bill.collectionAmt || 0
            ) > 0
        )
        : [];

      if (selectedBills.length === 0) {
        alert(
          "Please select at least one bill."
        );
        return;
      }
      const enteredVoucherNo = String(
        collectionVoucherFormData.colVNo ||
        ""
      ).trim();

      if (!enteredVoucherNo) {
        alert(
          autoVoucherNo === true
            ? "Voucher number could not be generated."
            : "Please enter Collection Voucher number."
        );

        return;
      }

      if (
        !/^\d+$/.test(enteredVoucherNo)
      ) {
        alert(
          "Collection Voucher number must contain numbers only."
        );

        return;
      }

      const payload = {
        ...collectionVoucherFormData,

        distributorId,
        firmId,

        collectionDate,
        colVNo: enteredVoucherNo,

        totalCollectionAmount:
          Number(totalCollectionAmount) || 0,

        totalCashCollection:
          Number(totalCashCollection) || 0,

        totalChequeCollection:
          Number(totalChequeCollection) || 0,

        totalBills:
          Number(totalBills) ||
          selectedBills.length,

        bills: selectedBills,
      };

     const url = editCollectionVoucherId
  ? `${API_URL}/transaction/collection-voucher/${editCollectionVoucherId}`
  : `${API_URL}/transaction/collection-voucher`;

const method =
  editCollectionVoucherId
    ? "PUT"
    : "POST";

const response = await secureFetch(
  url,
  {
    method,

    headers: {
      "Content-Type":
        "application/json",
      ...(!editCollectionVoucherId ? { "Idempotency-Key": collectionRequestKey.current } : {}),
    },

    body: JSON.stringify({ ...payload, ...(editCollectionVoucherId ? { expectedUpdatedAt: openedVersion.current } : {}) }),
  }
);

      const result =
        await response.json();

      if (
        !response.ok ||
        result.success === false
      ) {
        throw new Error(
          result.message ||
          "Collection Voucher save failed."
        );
      }

      const savedLabel = `Collection Voucher ${result.data?.colVNo || enteredVoucherNo} ${editCollectionVoucherId ? "updated" : "saved"}.`;
      const withoutReceipt = missingReceipts(result.data?.bills ? result.data : { bills: selectedBills });
      if (withoutReceipt) {
        appAlert({
          type: "warning", title: "Saved - receipts pending", confirmText: "OK",
          message: `${savedLabel} ${withoutReceipt} of ${selectedBills.length} bill(s) have no receipt, so nothing is posted for them and the voucher stays Pending. Edit the voucher to add each receipt; it cannot be reconciled until then.`,
        });
      } else alertDone(savedLabel);

      /*
       * Reset page first because newly saved
       * records appear on page 1.
       */
      setCollectionVoucherCurrentPage(
        1
      );

      /*
       * Reset the entry form.
       */
      setEditCollectionVoucherId(null);
      resetCollectionVoucherForm();

      /*
       * Open Collection Voucher list.
       */
      openTransactionList(
        "Collection Voucher"
      );

      /*
       * Reload only the first backend page.
       */
      await loadCollectionVoucherList({
        page: 1,

        limit:
          collectionVoucherRowsPerPage,

        search:
          collectionVoucherSearchDebounced,

        filters:
          collectionVoucherAppliedFilters,
      });
    } catch (error) {
      console.error(
        "Collection Voucher save error:",
        error
      );

      alertFailed(error.message || "The Collection Voucher could not be saved.");
    }
  };

  const loadPendingBillsSalesman =
    async (salesmanCode) => {

      const response = await fetch(
        `${API_URL}/transaction/collection-voucher/pending-bills/salesman/${salesmanCode}`
      );

      const result =
        await response.json();

      if (result.success) {

        setBillItems(result.data);

      }

    };

  const loadPendingBillsArea =
    async (areaCode) => {

      const response = await fetch(
        `${API_URL}/transaction/collection-voucher/pending-bills/area/${areaCode}`
      );

      const result =
        await response.json();

      if (result.success) {

        setBillItems(result.data);

      }

    };


  // const loadSalesmanBills = async () => {

  //   try {

  //     const response = await fetch(
  //       "${API_URL}/transaction/collection-voucher/pending-bills"
  //     );

  //     const result = await response.json();

  //     if (result.success) {

  //       const grouped = {};

  //       result.data.forEach(bill => {

  //         const salesman =
  //           bill.SalesmanCode ||
  //           bill.salesmanCode ||
  //           "NA";

  //         if (!grouped[salesman]) {

  //           grouped[salesman] = {
  //             code: salesman,
  //             name: salesman,
  //             selected: false,
  //             bills: []
  //           };
  //         }

  //         grouped[salesman].bills.push({
  //           billSeries: bill.BillSeries,
  //           billNo: bill.BillNo,
  //           billDate: bill.BillDate,
  //           partyCode: bill.PartyCode,
  //           partyName: bill.PartyName,
  //           billAmt: Number(bill.NetAmount || 0),
  //           balance: Number(
  //             bill.BalanceAmount ||
  //             bill.NetAmount ||
  //             0
  //           )
  //         });

  //       });

  //       setSalesmanBills(
  //         Object.values(grouped)
  //       );
  //     }

  //   } catch (err) {

  //     console.log(err);

  //   }
  // };


  const loadPendingBills = async () => {
    try {

      const response = await secureFetch(
        `${API_URL}/transaction/collection-voucher`
      );

      const result = await response.json();

      // if (result.success) {
      //   setPendingBillsApi(result.data || []);
      // }

    } catch (err) {
      console.log(err);
    }
  };
  /* =========================================================
   LOAD COLLECTION VOUCHER PAGINATED LIST
   ========================================================= */

  const loadCollectionVoucherList =
    useCallback(
      async ({
        page =
        collectionVoucherCurrentPage,

        limit =
        collectionVoucherRowsPerPage,

        search =
        collectionVoucherSearchDebounced,

        filters =
        collectionVoucherAppliedFilters,
      } = {}) => {
        const requestId = ++paginatedListRequestRef.current["Collection Voucher"];
        try {
          const distributorId =
            localStorage.getItem(
              "distributorId"
            );

          const firmId =
            localStorage.getItem(
              "firmId"
            );

          if (
            !distributorId ||
            !firmId
          ) {
            dispatch({
              type:
                "SET_COLLECTION_VOUCHERS",

              payload: [],
            });

            setCollectionVoucherTotalRecords(
              0
            );

            setCollectionVoucherTotalPages(
              1
            );

            setCollectionVoucherStartRecord(
              0
            );

            setCollectionVoucherEndRecord(
              0
            );

            return [];
          }

          setCollectionVoucherListLoading(
            true
          );

          const requestedPage =
            Number(page) > 0
              ? Number(page)
              : 1;

          const requestedLimit =
            Number(limit) > 0
              ? Number(limit)
              : 10;

          const query =
            new URLSearchParams({
              distributorId:
                String(
                  distributorId
                ),

              firmId:
                String(
                  firmId
                ),

              page:
                String(
                  requestedPage
                ),

              limit:
                String(
                  requestedLimit
                ),
            });

          const appendQueryValue = (
            key,
            value
          ) => {
            const cleanValue =
              String(
                value ?? ""
              ).trim();

            if (cleanValue) {
              query.set(
                key,
                cleanValue
              );
            }
          };

          appendQueryValue(
            "search",
            search
          );

          appendQueryValue(
            "fromDate",
            filters?.fromDate
          );

          appendQueryValue(
            "toDate",
            filters?.toDate
          );

          appendQueryValue(
            "collectionType",
            filters?.collectionType
          );

          appendQueryValue(
            "voucherNo",
            filters?.voucherNo
          );

          appendQueryValue(
            "minimumAmount",
            filters?.minimumAmount
          );
          appendQueryValue("status", filters?.status);

          const response =
            await secureFetch(
              `${API_URL}/transaction/collection-voucher/list?${query.toString()}`
            );

          const result =
            await response.json();

          if (
            !response.ok ||
            result.success === false
          ) {
            throw new Error(
              result.message ||
              "Failed to load Collection Voucher list."
            );
          }

          if (
            requestId !== paginatedListRequestRef.current["Collection Voucher"] ||
            activeTransactionRef.current !== "Collection Voucher"
          ) return [];

          const rawRecords =
            Array.isArray(
              result.records
            )
              ? result.records
              : Array.isArray(
                result.data
              )
                ? result.data
                : [];

          const mappedRecords =
            rawRecords.map(
              (record) => ({
                ...record,

                id:
                  record._id ||
                  record.id,

                _id:
                  record._id ||
                  record.id,

                selectedBills:
                  Array.isArray(
                    record.selectedBills
                  )
                    ? record.selectedBills
                    : Array.isArray(
                      record.bills
                    )
                      ? record.bills
                      : [],

                bills:
                  Array.isArray(
                    record.bills
                  )
                    ? record.bills
                    : Array.isArray(
                      record.selectedBills
                    )
                      ? record.selectedBills
                      : [],

                originalItem:
                  record,
              })
            );

          dispatch({
            type:
              "SET_COLLECTION_VOUCHERS",

            payload:
              mappedRecords,
          });

          const pagination =
            result.pagination || {};

          const returnedPage =
            Number(
              pagination.currentPage ||
              pagination.page ||
              requestedPage
            ) || 1;

          const returnedLimit =
            Number(
              pagination.limit ||
              requestedLimit
            ) || 10;

          const returnedTotalPages =
            Math.max(
              Number(
                pagination.totalPages ||
                1
              ),
              1
            );

          setCollectionVoucherCurrentPage(
            returnedPage
          );

          setCollectionVoucherRowsPerPage(
            returnedLimit
          );

          setCollectionVoucherTotalRecords(
            Number(
              pagination.totalRecords ||
              0
            )
          );

          setCollectionVoucherTotalPages(
            returnedTotalPages
          );

          setCollectionVoucherStartRecord(
            Number(
              pagination.startRecord ||
              0
            )
          );

          setCollectionVoucherEndRecord(
            Number(
              pagination.endRecord ||
              0
            )
          );

          return mappedRecords;
        } catch (error) {
          console.error(
            "Collection Voucher list load error:",
            error
          );

          dispatch({
            type:
              "SET_COLLECTION_VOUCHERS",

            payload: [],
          });

          setCollectionVoucherTotalRecords(
            0
          );

          setCollectionVoucherTotalPages(
            1
          );

          setCollectionVoucherStartRecord(
            0
          );

          setCollectionVoucherEndRecord(
            0
          );

          alertFailed(
            error.message ||
            "Unable to load Collection Voucher list."
          );

          return [];
        } finally {
          setCollectionVoucherListLoading(
            false
          );
        }
      },
      [
        dispatch,
        collectionVoucherCurrentPage,
        collectionVoucherRowsPerPage,
        collectionVoucherSearchDebounced,
        collectionVoucherAppliedFilters,
      ]
    );

  /* =========================================================
   COLLECTION VOUCHER SEARCH DEBOUNCE
   ========================================================= */

  useEffect(() => {
    const timer =
      window.setTimeout(() => {
        setCollectionVoucherSearchDebounced(
          String(
            collectionVoucherSearch ||
            ""
          ).trim()
        );

        setCollectionVoucherCurrentPage(
          1
        );
      }, 400);

    return () => {
      window.clearTimeout(
        timer
      );
    };
  }, [collectionVoucherSearch]);

  /* =========================================================
     LOAD COLLECTION VOUCHER LIST
     ========================================================= */

  useEffect(() => {
    const collectionVoucherListIsOpen =
      activeTransaction ===
      "Collection Voucher" &&
      !transactionFormMode?.[
      "Collection Voucher"
      ];

    if (
      !collectionVoucherListIsOpen
    ) {
      return;
    }

    loadCollectionVoucherList({
      page:
        collectionVoucherCurrentPage,

      limit:
        collectionVoucherRowsPerPage,

      search:
        collectionVoucherSearchDebounced,

      filters:
        collectionVoucherAppliedFilters,
    });
  }, [
    activeTransaction,
    transactionFormMode?.[
    "Collection Voucher"
    ],
    collectionVoucherCurrentPage,
    collectionVoucherRowsPerPage,
    collectionVoucherSearchDebounced,
    collectionVoucherAppliedFilters,
    loadCollectionVoucherList,
  ]);

  const loadNextCollectionVoucherNo = async () => {
    if (autoVoucherNo !== true) {
      return;
    }
    try {
      const distributorId = String(
        localStorage.getItem("distributorId") || ""
      ).trim();

      const firmId = String(
        localStorage.getItem("firmId") || ""
      ).trim();

      if (
        !distributorId ||
        !firmId
      ) {
        console.error(
          "Collection Voucher number not loaded because distributorId or firmId is missing."
        );

        return;
      }

      const query = new URLSearchParams({
        distributorId,
        firmId
      });

      const response = await fetch(
        `${API_URL}/transaction/collection-voucher-next-no?${query.toString()}`
      );

      const result = await response.json();

      console.log(
        "Collection Voucher next-number response:",
        result
      );

      if (
        !response.ok ||
        result.success === false
      ) {
        throw new Error(
          result.message ||
          "Failed to load next Collection Voucher number."
        );
      }

      const nextNo =
        Number(result.nextNo) || 1;

      setCollectionVoucherFormData(
        (previous) => ({
          ...previous,
          colVNo: nextNo
        })
      );
    } catch (error) {
      console.error(
        "Collection Voucher next-number error:",
        error
      );

      alertFailed(
        error.message ||
        "Unable to generate Collection Voucher number."
      );
    }
  };

  const resetCollectionVoucherForm = () => {
    collectionRequestKey.current = newRequestKey("collection-voucher");
    setCollectionSalesInvoices(null);
    setCollectionVoucherFormData({
      collectionDate:
        new Date()
          .toISOString()
          .split("T")[0],

      colVNo: "",

      narration: "",

      collectionType:
        "Bill wise",
    });

    setBillItems([]);

    setTotalCollectionAmount(0);

    setTotalCashCollection(0);

    setTotalChequeCollection(0);

    setTotalBills(0);

    setEditCollectionVoucherId(
      null
    );
  };
  const editCollectionVoucher = (
    voucher
  ) => {
    if (!voucher) {
      return;
    }

    openedVersion.current = voucher.updatedAt || "";
    setEditCollectionVoucherId(
      voucher._id ||
      voucher.id ||
      ""
    );

    setCollectionVoucherFormData({
      collectionDate:
        String(
          voucher.collectionDate ||
          voucher.vDate ||
          ""
        ).slice(0, 10),

      colVNo:
        voucher.colVNo ||
        voucher.collectionVNo ||
        voucher.vNo ||
        "",

      narration:
        voucher.narration ||
        "",

      collectionType:
        voucher.collectionType ||
        voucher.type ||
        "Bill wise",
    });

    const voucherBills =
      Array.isArray(voucher.bills)
        ? voucher.bills
        : Array.isArray(
          voucher.selectedBills
        )
          ? voucher.selectedBills
          : [];

    setBillItems(
      voucherBills.map((bill, index) => ({
        ...bill,
        id: bill.id || `${bill.billSeries || ""}-${bill.billNo || ""}-${index}`,
        selected: true,
        receiptAmt: bill.receiptId ? Number(bill.collectionAmt) || 0 : 0,
      }))
    );

    setTotalCollectionAmount(
      Number(
        voucher.totalCollectionAmount ||
        voucher.totalAmount ||
        0
      )
    );

    setTotalCashCollection(
      Number(
        voucher.totalCashCollection ||
        0
      )
    );

    setTotalChequeCollection(
      Number(
        voucher.totalChequeCollection ||
        0
      )
    );

    setTotalBills(
      Number(
        voucher.totalBills ||
        voucher.billCount ||
        voucherBills.length ||
        0
      )
    );

   setActiveTransaction(
  "Collection Voucher"
);

setTransactionFormMode((prev) => ({
  ...prev,
  "Collection Voucher": true,
}));
  };

  const deleteCollectionVoucher =
    async (id) => {
      if (!id) {
        alert(
          "Collection Voucher ID not found."
        );
        return;
      }

      const confirmed =
        await appConfirm({ type: "danger", title: "Delete Collection Voucher?", message:
          "Are you sure you want to delete this Collection Voucher? Its receipts stay saved. To reopen a bill, cancel that bill's receipt."
        });

      if (!confirmed) {
        return;
      }

      try {
        const response =
          await secureFetch(
            `${API_URL}/transaction/collection-voucher/${encodeURIComponent(
              id
            )}`,
            {
              method: "DELETE",
            }
          );

        const result =
          await response.json();

        if (
          !response.ok ||
          result.success === false
        ) {
          throw new Error(
            result.message ||
            "Collection Voucher deletion failed."
          );
        }

        const recordsAfterDelete =
          Math.max(
            collectionVoucherTotalRecords -
            1,
            0
          );

        const pagesAfterDelete =
          Math.max(
            Math.ceil(
              recordsAfterDelete /
              collectionVoucherRowsPerPage
            ),
            1
          );

        const pageAfterDelete =
          Math.min(
            collectionVoucherCurrentPage,
            pagesAfterDelete
          );

        setCollectionVoucherCurrentPage(
          pageAfterDelete
        );

        await loadCollectionVoucherList({
          page:
            pageAfterDelete,

          limit:
            collectionVoucherRowsPerPage,

          search:
            collectionVoucherSearchDebounced,

          filters:
            collectionVoucherAppliedFilters,
        });

        alertDone(`Collection Voucher ${collectionVoucherRows.find((row) => String(row._id || row.id) === String(id))?.colVNo || ""} cancelled. Its receipts stay saved.`);
      } catch (error) {
        console.error(
          "Collection Voucher delete error:",
          error
        );

        alertFailed(error.message || "The Collection Voucher could not be cancelled.");
      }
    };
  // =========================
  // RENDER FUNCTIONS
  // =========================


  const loadReceipts = async (shouldApply = () => true) => {
    try {
      const response = await secureFetch(
        `${API_URL}/transaction/receipt`
      );

      const result = await response.json();

      if (!result.success) {
        return false;
      }

      const receipts = (result.data || []).map((r) => ({
        id: r._id,

        header: {
          receiptDate: r.receiptDate || "",
          rno: r.rno || "",
          billSeries: r.billSeries || "",
          billNo: r.billNo || "",
          partyName: r.partyName || "",
          salesman: r.salesmanName || r.salesman || "",
          bankCash: r.bankCash || "",
          bankCashName: r.bankCashName || "",
          chequeNo: r.chequeNo || "",
          chequeDate: r.chequeDate || "",
          narration: r.narration || "",
          receiptAmount: Number(r.receiptAmount || 0),
          drawerBank: r.drawerBankName || r.drawerBank || "",
          micr: r.micr || "",
          loadNo: r.loadNo || "",
        },

        items: r.receiptBills || [],

        summary: {
          totalAdjusted: Number(r.receiptAmount || 0),
          balanceAmount: 0,
          totalDiscount: (r.receiptBills || []).reduce(
            (sum, item) => sum + Number(item.discAmt || item.discAmount || 0),
            0
          ),
        },
      }));

      if (shouldApply()) {
        dispatch({
          type: "SET_RECEIPTS",
          payload: receipts,
        });
      }
      return true;

    } catch (err) {
      console.error("LOAD RECEIPTS ERROR =", err);
      return false;
    }
  };
  /* =========================================================
   LOAD RECEIPT LIST
   BACKEND SEARCH + FILTER + PAGINATION

   This is separate from loadReceipts().
   loadReceipts() continues supporting the existing flow.
   ========================================================= */

  const loadReceiptList = useCallback(
    async ({
      page = receiptListCurrentPage,
      limit = receiptListRowsPerPage,
      search = receiptListSearchDebounced,
      filters = receiptAppliedFilters,
    } = {}) => {
      const requestId = ++paginatedListRequestRef.current.Receipt;
      try {
        const distributorId =
          localStorage.getItem("distributorId");

        const firmId =
          localStorage.getItem("firmId");

        if (!distributorId || !firmId) {
          dispatch({
            type: "SET_RECEIPTS",
            payload: [],
          });

          setReceiptListTotalRecords(0);
          setReceiptListTotalPages(1);
          setReceiptListStartRecord(0);
          setReceiptListEndRecord(0);

          return;
        }

        setReceiptListLoading(true);

        const query =
          new URLSearchParams({
            distributorId,
            firmId,

            page: String(page),
            limit: String(limit),
          });

        const cleanSearch = String(
          search || ""
        ).trim();

        const appliedFilters =
          filters || {};

        if (cleanSearch) {
          query.set(
            "search",
            cleanSearch
          );
        }

        if (appliedFilters.fromDate) {
          query.set(
            "fromDate",
            appliedFilters.fromDate
          );
        }

        if (appliedFilters.toDate) {
          query.set(
            "toDate",
            appliedFilters.toDate
          );
        }

        if (appliedFilters.receiptType) {
          query.set(
            "receiptType",
            appliedFilters.receiptType
          );
        }

        if (appliedFilters.party) {
          query.set(
            "party",
            appliedFilters.party
          );
        }

        const response = await secureFetch(
          `${API_URL}/transaction/receipt/list?${query.toString()}`
        );

        const result =
          await response.json();

        if (
          !response.ok ||
          result.success === false
        ) {
          throw new Error(
            result.message ||
            "Failed to load Receipt list."
          );
        }

        if (
          requestId !== paginatedListRequestRef.current.Receipt ||
          activeTransactionRef.current !== "Receipt"
        ) return [];

        const pagination =
          result.pagination || {};

        const rawReceipts =
          Array.isArray(result.receipts)
            ? result.receipts
            : Array.isArray(result.data)
              ? result.data
              : [];

        /*
         * Keep exactly the same Receipt object structure
         * currently used by your table, edit and view buttons.
         */
        const mappedReceipts =
          rawReceipts.map((receipt) => ({
            id:
              receipt._id ||
              receipt.id,

            _id:
              receipt._id ||
              receipt.id,

            header: {
              receiptDate:
                receipt.receiptDate || "",

              rno:
                receipt.rno || "",

              billSeries:
                receipt.billSeries || "",

              billNo:
                receipt.billNo || "",

              partyId:
                receipt.partyId || "",

              partyName:
                receipt.partyName || "",

              salesmanId:
                receipt.salesmanId || "",

              salesman:
                receipt.salesmanName ||
                receipt.salesman ||
                "",

              salesmanName:
                receipt.salesmanName ||
                receipt.salesman ||
                "",

              receiptSeries:
                receipt.receiptSeries || "",

              receiptMode:
                receipt.receiptMode ||
                receipt.paymentMode ||
                "",

              paymentMode:
                receipt.paymentMode || "",

              upiId:
                receipt.upiId || "",

              transactionNo:
                receipt.transactionNo || "",

              bankCash:
                receipt.bankCash || "",

              bankCashName:
                receipt.bankCashName || "",

              receiptAmount:
                Number(
                  receipt.receiptAmount || 0
                ),

              chequeNo:
                receipt.chequeNo || "",

              chequeDate:
                receipt.chequeDate || "",

              drawerBankId:
                receipt.drawerBankId || "",

              drawerBank:
                receipt.drawerBankName ||
                receipt.drawerBank ||
                "",

              drawerBankName:
                receipt.drawerBankName ||
                receipt.drawerBank ||
                "",

              micr:
                receipt.micr || "",

              narration:
                receipt.narration || "",

              receiptSource:
                receipt.receiptSource || "",

              loadSeries:
                receipt.loadSeries || "",

              loadNo:
                receipt.loadNo || "",

              rloadNo:
                receipt.rloadNo || "",

              docketNo:
                receipt.docketNo || "",

              companyId:
                receipt.companyId || "",

              firmId:
                receipt.firmId || "",

              distributorId:
                receipt.distributorId || "",
            },

            items:
              Array.isArray(
                receipt.receiptBills
              )
                ? receipt.receiptBills
                : [],

            receiptBills:
              Array.isArray(
                receipt.receiptBills
              )
                ? receipt.receiptBills
                : [],

            summary: {
              totalAdjusted:
                Array.isArray(
                  receipt.receiptBills
                )
                  ? receipt.receiptBills.reduce(
                    (total, item) =>
                      total +
                      Number(
                        item.nowAdjust ||
                        0
                      ),
                    0
                  )
                  : Number(
                    receipt.receiptAmount ||
                    0
                  ),

              balanceAmount:
                Array.isArray(
                  receipt.receiptBills
                )
                  ? receipt.receiptBills.reduce(
                    (total, item) =>
                      total +
                      Number(
                        item.balanceAmt ||
                        0
                      ),
                    0
                  )
                  : 0,

              totalDiscount:
                Array.isArray(
                  receipt.receiptBills
                )
                  ? receipt.receiptBills.reduce(
                    (total, item) =>
                      total +
                      Number(
                        item.discAmt ||
                        item.discAmount ||
                        0
                      ),
                    0
                  )
                  : 0,
            },

            originalItem:
              receipt,
          }));

        dispatch({
          type: "SET_RECEIPTS",
          payload: mappedReceipts,
        });
        setReceiptListSummary(result.summary || {});

        const returnedPage =
          Number(
            pagination.currentPage ||
            pagination.page ||
            page ||
            1
          );

        setReceiptListCurrentPage(
          returnedPage
        );

        setReceiptListRowsPerPage(
          Number(
            pagination.limit ||
            limit ||
            10
          )
        );

        setReceiptListTotalRecords(
          Number(
            pagination.totalRecords ||
            0
          )
        );

        setReceiptListTotalPages(
          Math.max(
            Number(
              pagination.totalPages ||
              1
            ),
            1
          )
        );

        setReceiptListStartRecord(
          Number(
            pagination.startRecord ||
            0
          )
        );

        setReceiptListEndRecord(
          Number(
            pagination.endRecord ||
            0
          )
        );
      } catch (error) {
        if (
          requestId !== paginatedListRequestRef.current.Receipt ||
          activeTransactionRef.current !== "Receipt"
        ) return [];
        console.error(
          "Receipt list load error:",
          error
        );

        dispatch({
          type: "SET_RECEIPTS",
          payload: [],
        });

        setReceiptListTotalRecords(0);
        setReceiptListTotalPages(1);
        setReceiptListStartRecord(0);
        setReceiptListEndRecord(0);

        alertFailed(
          error.message ||
          "Unable to load Receipt list."
        );
      } finally {
        setReceiptListLoading(false);
      }
    },
    [
      dispatch,
      receiptListCurrentPage,
      receiptListRowsPerPage,
      receiptListSearchDebounced,
      receiptAppliedFilters,
    ]
  );
  /* =========================================================
     RECEIPT LIST SEARCH DEBOUNCE
     ========================================================= */

  useEffect(() => {
    const timer =
      window.setTimeout(() => {
        setReceiptListSearchDebounced(
          String(
            receiptListSearch || ""
          ).trim()
        );

        setReceiptListCurrentPage(1);
      }, 400);

    return () => {
      window.clearTimeout(timer);
    };
  }, [receiptListSearch]);

  /* =========================================================
     LOAD RECEIPT LIST WHEN PAGE, LIMIT,
     SEARCH OR APPLIED FILTER CHANGES
     ========================================================= */

  useEffect(() => {
    const receiptListIsOpen =
      activeTransaction === "Receipt" &&
      !transactionFormMode?.Receipt;

    if (!receiptListIsOpen) {
      return;
    }

    loadReceiptList({
      page:
        receiptListCurrentPage,

      limit:
        receiptListRowsPerPage,

      search:
        receiptListSearchDebounced,

      filters:
        receiptAppliedFilters,
    });
  }, [
    activeTransaction,
    transactionFormMode?.Receipt,
    receiptListCurrentPage,
    receiptListRowsPerPage,
    receiptListSearchDebounced,
    receiptAppliedFilters,
    loadReceiptList,
  ]);

  /* =========================================================
   RECEIPT LIST FILTER AND PAGINATION
   ========================================================= */


  /* =========================================================
     RECEIPT LIST ROWS
  
     Search, filter and pagination are now
     performed by the backend.
     ========================================================= */

  const receiptListRows =
    Array.isArray(state.receipts)
      ? state.receipts
      : [];

  const filteredReceiptList =
    receiptListRows;

  const paginatedReceiptList =
    receiptListRows;

  const receiptActiveFilterCount = [
    receiptAppliedFilters.fromDate,
    receiptAppliedFilters.toDate,
    receiptAppliedFilters.receiptType,
    receiptAppliedFilters.party,
  ].filter((value) =>
    String(value || "").trim()
  ).length;

  const receiptListSafePage =
    receiptListCurrentPage;

  const receiptListShowingFrom =
    receiptListStartRecord;

  const receiptListShowingTo =
    receiptListEndRecord;

  const getReceiptPaginationPages = () => {
    const pages = [];

    const startPage = Math.max(
      1,
      receiptListCurrentPage - 2
    );

    const endPage = Math.min(
      receiptListTotalPages,
      receiptListCurrentPage + 2
    );

    for (
      let pageNumber = startPage;
      pageNumber <= endPage;
      pageNumber += 1
    ) {
      pages.push(pageNumber);
    }

    return pages;
  };

  const loadChequeBounces = async () => {
    try {
      const res = await secureFetch(
        `${API_URL}/transaction/cheque-bounce`
      );

      const result =
        await res.json();

      if (!result.success) return;

      dispatch({
        type: "SET_CHEQUE_BOUNCES",
        payload: result.data
      });

    } catch (err) {
      console.log(err);
    }
  };
  /* =========================================================
   LOAD CHEQUE BOUNCE PAGINATED LIST
   ========================================================= */

  const loadChequeBounceList = useCallback(
    async ({
      page =
      chequeBounceListCurrentPage,

      limit =
      chequeBounceListRowsPerPage,

      search =
      chequeBounceListSearchDebounced,

      filters =
      chequeBounceAppliedFilters,
    } = {}) => {
      const requestId = ++paginatedListRequestRef.current["Cheque Bounce"];
      try {
        const distributorId =
          localStorage.getItem(
            "distributorId"
          );

        const firmId =
          localStorage.getItem(
            "firmId"
          );

        if (
          !distributorId ||
          !firmId
        ) {
          dispatch({
            type:
              "SET_CHEQUE_BOUNCES",
            payload: [],
          });

          setChequeBounceListTotalRecords(
            0
          );

          setChequeBounceListTotalPages(
            1
          );

          setChequeBounceListStartRecord(
            0
          );

          setChequeBounceListEndRecord(
            0
          );

          return;
        }

        setChequeBounceListLoading(
          true
        );

        const query =
          new URLSearchParams({
            distributorId,
            firmId,

            page:
              String(page),

            limit:
              String(limit),
          });

        const cleanSearch =
          String(
            search || ""
          ).trim();

        const appliedFilters =
          filters || {};

        if (cleanSearch) {
          query.set(
            "search",
            cleanSearch
          );
        }

        if (
          appliedFilters.fromDate
        ) {
          query.set(
            "fromDate",
            appliedFilters.fromDate
          );
        }

        if (
          appliedFilters.toDate
        ) {
          query.set(
            "toDate",
            appliedFilters.toDate
          );
        }

        if (
          appliedFilters.party
        ) {
          query.set(
            "party",
            appliedFilters.party
          );
        }

        if (
          appliedFilters.bank
        ) {
          query.set(
            "bank",
            appliedFilters.bank
          );
        }

        if (
          appliedFilters.chequeNo
        ) {
          query.set(
            "chequeNo",
            appliedFilters.chequeNo
          );
        }
        if (appliedFilters.status) query.set("status", appliedFilters.status);

        const response =
          await secureFetch(
            `${API_URL}/transaction/cheque-bounce/list?${query.toString()}`
          );

        const result =
          await response.json();

        if (
          !response.ok ||
          result.success === false
        ) {
          throw new Error(
            result.message ||
            "Failed to load Cheque Bounce list."
          );
        }

        if (
          requestId !== paginatedListRequestRef.current["Cheque Bounce"] ||
          activeTransactionRef.current !== "Cheque Bounce"
        ) return [];

        const pagination =
          result.pagination || {};

        const rawRecords =
          Array.isArray(
            result.records
          )
            ? result.records
            : Array.isArray(
              result.data
            )
              ? result.data
              : [];

        const mappedRecords =
          rawRecords.map(
            (record) => ({
              ...record,

              id:
                record._id ||
                record.id,

              _id:
                record._id ||
                record.id,

              accountNameDr:
                record.partyName ||
                "",

              accountNameCr:
                record.bankName ||
                "",

              trndate:
                record.chqBounceDate ||
                "",

              trnno:
                record.chqBounceNo ||
                "",

              recNo:
                record.receiptNo ||
                "",

              originalItem:
                record,
            })
          );

        dispatch({
          type:
            "SET_CHEQUE_BOUNCES",
          payload:
            mappedRecords,
        });

        setChequeBounceListCurrentPage(
          Number(
            pagination.currentPage ||
            pagination.page ||
            page ||
            1
          )
        );

        setChequeBounceListRowsPerPage(
          Number(
            pagination.limit ||
            limit ||
            10
          )
        );

        setChequeBounceListTotalRecords(
          Number(
            pagination.totalRecords ||
            0
          )
        );

        setChequeBounceListTotalPages(
          Math.max(
            Number(
              pagination.totalPages ||
              1
            ),
            1
          )
        );

        setChequeBounceListStartRecord(
          Number(
            pagination.startRecord ||
            0
          )
        );

        setChequeBounceListEndRecord(
          Number(
            pagination.endRecord ||
            0
          )
        );
      } catch (error) {
        if (
          requestId !== paginatedListRequestRef.current["Cheque Bounce"] ||
          activeTransactionRef.current !== "Cheque Bounce"
        ) return [];
        console.error(
          "Cheque Bounce list load error:",
          error
        );

        dispatch({
          type:
            "SET_CHEQUE_BOUNCES",
          payload: [],
        });

        setChequeBounceListTotalRecords(
          0
        );

        setChequeBounceListTotalPages(
          1
        );

        setChequeBounceListStartRecord(
          0
        );

        setChequeBounceListEndRecord(
          0
        );

        alertFailed(
          error.message ||
          "Unable to load Cheque Bounce list."
        );
      } finally {
        setChequeBounceListLoading(
          false
        );
      }
    },
    [
      dispatch,
      chequeBounceListCurrentPage,
      chequeBounceListRowsPerPage,
      chequeBounceListSearchDebounced,
      chequeBounceAppliedFilters,
    ]
  );
  useEffect(() => {
    const timer =
      window.setTimeout(() => {
        setChequeBounceListSearchDebounced(
          String(
            chequeBounceListSearch ||
            ""
          ).trim()
        );

        setChequeBounceListCurrentPage(
          1
        );
      }, 400);

    return () => {
      window.clearTimeout(timer);
    };
  }, [chequeBounceListSearch]);
  useEffect(() => {
    const chequeBounceListIsOpen =
      activeTransaction ===
      "Cheque Bounce" &&
      !transactionFormMode?.[
      "Cheque Bounce"
      ];

    if (!chequeBounceListIsOpen) {
      return;
    }

    loadChequeBounceList({
      page:
        chequeBounceListCurrentPage,

      limit:
        chequeBounceListRowsPerPage,

      search:
        chequeBounceListSearchDebounced,

      filters:
        chequeBounceAppliedFilters,
    });
  }, [
    activeTransaction,
    transactionFormMode?.[
    "Cheque Bounce"
    ],
    chequeBounceListCurrentPage,
    chequeBounceListRowsPerPage,
    chequeBounceListSearchDebounced,
    chequeBounceAppliedFilters,
    loadChequeBounceList,
  ]);
  const renderReceiptList = () => (
    <div className="erp-transaction-list-page receipt-premium-list-page">
      {/* =====================================================
          PAGE HEADER
          ===================================================== */}

      <div className="receipt-premium-heading">
        <div className="receipt-premium-title">
          <h2>Receipt List</h2>

          <p>
            Manage all customer receipt transactions
          </p>
        </div>

        <div className="receipt-premium-heading-actions">
          {receiptPermission.add && (
          <button
            type="button"
            className="receipt-premium-button receipt-premium-add-button"
            onClick={() => {
              resetReceiptForm();
              openTransactionEntry("Receipt");
            }}
          >
            <Plus size={14} />
            New Receipt
          </button>
          )}
          {receiptPermission.export && exportButtons("Receipt", "/transaction/receipt/list", { search: receiptListSearchDebounced, ...receiptAppliedFilters },
            "receipt-premium-button receipt-premium-excel-button", "receipt-premium-button receipt-premium-pdf-button", 14)}

          <button
            type="button"
            className="receipt-premium-button receipt-premium-print-button"
            onClick={() => window.print()}
          >
            <Printer size={14} />
            Print List
          </button>
        </div>
      </div>

      {/* =====================================================
          SUMMARY CARDS
          ===================================================== */}

      <div className="receipt-premium-summary-grid">
        {/* TODAY'S RECEIPTS */}

        <div className="receipt-premium-summary-card">
          <div className="receipt-premium-summary-icon blue">
            <CalendarDays size={18} />
          </div>

          <div className="receipt-premium-summary-content">
            <span>Today's Receipts</span>

            <strong>{receiptListSummary.today ?? "-"}</strong>

            <small>
              {new Date().toLocaleDateString("en-GB")}
            </small>
          </div>

          <div className="receipt-card-decoration" />
        </div>

        {/* TOTAL RECEIPTS */}

        <div className="receipt-premium-summary-card">
          <div className="receipt-premium-summary-icon blue">
            <ReceiptText size={18} />
          </div>

          <div className="receipt-premium-summary-content">
            <span>Total Receipts</span>

            <strong>{receiptListSummary.count ?? receiptListTotalRecords}</strong>

            <small>All Time</small>
          </div>

          <div className="receipt-card-decoration" />
        </div>

        {/* CHEQUE RECEIPTS */}

        <div className="receipt-premium-summary-card">
          <div className="receipt-premium-summary-icon orange">
            <Clock3 size={18} />
          </div>

          <div className="receipt-premium-summary-content">
            <span>Bank Receipts</span>

            <strong>{receiptListSummary.bank ?? "-"}</strong>

            <small>Cheque, UPI, transfer, card</small>
          </div>

          <div className="receipt-card-decoration" />
        </div>

        {/* CASH RECEIPTS */}

        <div className="receipt-premium-summary-card">
          <div className="receipt-premium-summary-icon red">
            <CircleX size={18} />
          </div>

          <div className="receipt-premium-summary-content">
            <span>Cash Receipts</span>

            <strong>{receiptListSummary.cash ?? "-"}</strong>

            <small>Cash transactions</small>
          </div>

          <div className="receipt-card-decoration" />
        </div>

        {/* RECEIPT VALUE */}

        <div className="receipt-premium-summary-card">
          <div className="receipt-premium-summary-icon violet">
            <Wallet size={18} />
          </div>

          <div className="receipt-premium-summary-content">
            <span>Receipt Value</span>

            <strong>₹{" "}{Number(receiptListSummary.amount || 0).toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</strong>

            <small>Filtered Result</small>
          </div>

          <div className="receipt-card-decoration" />
        </div>
      </div>
      {/* =====================================================
          SEARCH TOOLBAR
          ===================================================== */}

      <div className="receipt-premium-toolbar">
        <div className="receipt-premium-search-box">
          <Search size={15} />

          <input
            type="text"
            value={receiptListSearch}
            placeholder="Search receipts, parties, cheque no..."
            onChange={(event) =>
              setReceiptListSearch(
                event.target.value
              )
            }
          />

          {receiptListSearch && (
            <button
              type="button"
              className="receipt-premium-clear-search"
              onClick={() =>
                setReceiptListSearch("")
              }
            >
              ×
            </button>
          )}
        </div>

        <button
          type="button"
          className={`receipt-premium-filter-button ${receiptFiltersVisible
            ? "active"
            : receiptActiveFilterCount > 0
              ? "has-active-filters"
              : ""
            }`}
          aria-expanded={receiptFiltersVisible}
          onClick={() =>
            setReceiptFiltersVisible(
              (previous) => !previous
            )
          }
        >
          <SlidersHorizontal size={15} />

          Apply Filter

          {receiptActiveFilterCount > 0 && (
            <span className="receipt-filter-count">
              {receiptActiveFilterCount}
            </span>
          )}

          <ChevronDown
            size={14}
            className={
              receiptFiltersVisible
                ? "receipt-filter-chevron open"
                : "receipt-filter-chevron"
            }
          />
        </button>
      </div>{receiptFiltersVisible && (
        <div className="receipt-premium-filter-panel">
          <div className="receipt-filter-field">
            <label>From Date</label>

            <input
              type="date"
              value={
                receiptDraftFilters.fromDate
              }
              onChange={(event) =>
                handleReceiptDraftFilterChange(
                  "fromDate",
                  event.target.value
                )
              }
            />
          </div>

          <div className="receipt-filter-field">
            <label>To Date</label>

            <input
              type="date"
              value={
                receiptDraftFilters.toDate
              }
              onChange={(event) =>
                handleReceiptDraftFilterChange(
                  "toDate",
                  event.target.value
                )
              }
            />
          </div>

          <div className="receipt-filter-field">
            <label>Receipt Type</label>

            <select
              value={
                receiptDraftFilters.receiptType
              }
              onChange={(event) =>
                handleReceiptDraftFilterChange(
                  "receiptType",
                  event.target.value
                )
              }
            >
              <option value="">All Types</option>
              <option value="cash">
                Cash Receipt
              </option>
              <option value="cheque">
                Bank / Cheque Receipt
              </option>
            </select>
          </div>

          <div className="receipt-filter-field">
            <label>Party Name</label>

            <input
              type="text"
              value={receiptDraftFilters.party}
              placeholder="Enter party name"
              onChange={(event) =>
                handleReceiptDraftFilterChange(
                  "party",
                  event.target.value
                )
              }
              onKeyDown={(event) => {
                if (event.key === "Enter") {
                  event.preventDefault();
                  applyReceiptListFilters();
                }
              }}
            />
          </div>

          <div className="receipt-filter-actions">
            <button
              type="button"
              className="receipt-filter-clear-button"
              onClick={clearReceiptListFilters}
            >
              Clear
            </button>

            <button
              type="button"
              className="receipt-filter-apply-button"
              onClick={applyReceiptListFilters}
            >
              <SlidersHorizontal size={14} />
              Apply Filter
            </button>
          </div>
        </div>
      )}
      {/* =====================================================
          TABLE CARD
          ===================================================== */}

      <div className="receipt-premium-table-card">
        <div className="receipt-premium-table-scroll">
          <table className="receipt-premium-table">
            <thead>
              <tr>
                <th className="receipt-premium-sr-column">
                  SrNo
                </th>

                <th>Date</th>
                <th>Series</th>
                <th>Voucher No</th>
                <th>Credit Account</th>
                <th className="receipt-premium-amount-column">
                  Amount
                </th>
                <th>Debit Account</th>
                <th>Chq No</th>
                <th>Chq Date</th>
                <th>Salesman</th>
                <th>Narration</th>
                <th>Bank Code</th>
                <th>Load No</th>
                <th>Add User</th>
                <th>Edit User</th>
                <th>Edit Date.Time</th>
                <th>Docket No</th>

                <th className="receipt-premium-actions-column">
                  Actions
                </th>
              </tr>
            </thead>

            <tbody>
              {receiptListLoading ? (
                <tr>
                  <td
                    colSpan={18}
                    className="receipt-premium-empty-row"
                  >
                    <span className="erp-loading-bar erp-loading-bar--inline" aria-hidden="true" /> Loading Receipt records...
                  </td>
                </tr>
              ) : paginatedReceiptList.length === 0 ? (
                <tr>
                  <td
                    colSpan={18}
                    className="receipt-premium-empty-row"
                  >
                    No Receipt records found
                  </td>
                </tr>
              ) : (
                paginatedReceiptList.map((receipt, index) => {
                  const header = receipt?.header || {};

                  const serialNumber =
                    receiptListStartRecord > 0
                      ? receiptListStartRecord + index
                      : index + 1;

                  const receiptSeries =
                    header.receiptSeries || header.billSeries || "REC";

                  const voucherNo =
                    header.rno || "-";

                  const creditAccount =
                    header.partyName || "-";

                  const debitAccount =
                    resolveBankCashAccountName(
                      header.bankCash ||
                      header.bankCashName ||
                      ""
                    ) || "-";

                  const receiptAmount =
                    Number(header.receiptAmount || 0);

                  return (
                    <tr
                      key={
                        receipt.id ||
                        receipt._id ||
                        index
                      }
                    >
                      {/* SrNo */}
                      <td>
                        {serialNumber}
                      </td>

                      {/* Date */}
                      <td>
                        {header.receiptDate || "-"}
                      </td>

                      {/* Series */}
                      <td>
                        {receiptSeries}
                      </td>

                      {/* Voucher No */}
                      <td>
                        {voucherNo}
                      </td>

                      {/* Credit Account */}
                      <td>
                        {creditAccount}
                      </td>

                      {/* Amount */}
                      <td className="amount-cell">
                        ₹
                        {receiptAmount.toLocaleString(
                          "en-IN",
                          {
                            minimumFractionDigits: 2,
                            maximumFractionDigits: 2,
                          }
                        )}
                      </td>

                      {/* Debit Account */}
                      <td>
                        {debitAccount}
                      </td>

                      {/* Cheque No */}
                      <td>
                        {header.chequeNo || "-"}
                      </td>

                      {/* Cheque Date */}
                      <td>
                        {header.chequeDate || "-"}
                      </td>

                      {/* Salesman */}
                      <td>
                        {header.salesmanName ||
                          header.salesman ||
                          "-"}
                      </td>

                      {/* Narration */}
                      <td>
                        {header.narration || "-"}
                      </td>

                      {/* Bank Code / Drawer Bank */}
                      <td>
                        {header.drawerBankName ||
                          header.drawerBank ||
                          header.drawerBankId ||
                          "-"}
                      </td>

                      {/* Load No */}
                      <td>
                        {header.loadNo || "-"}
                      </td>

                      {/* Add User */}
                      <td>
                        {header.addUser || "-"}
                      </td>

                      {/* Edit User */}
                      <td>
                        {header.editUser || "-"}
                      </td>

                      {/* Edit Date.Time */}
                      <td>
                        {header.updatedAt
                          ? new Date(
                            header.updatedAt
                          ).toLocaleString("en-IN")
                          : "-"}
                      </td>

                      {/* Docket No */}
                      <td>
                        {header.docketNo ||
                          header.rloadNo ||
                          "-"}
                      </td>

                      {/* Actions */}
                      <td>
                        <div className="receipt-premium-actions">
                          <button
                            type="button"
                            className="receipt-premium-action-button view"
                            title="View Receipt"
                            onClick={() => {
                              setIsFormReadOnly(true);
                              editReceipt(receipt);
                            }}
                          >
                            <Eye size={14} />
                          </button>
{receiptPermission.edit && (
                          <button
                            type="button"
                            className="receipt-premium-action-button edit"
                            title="Edit Receipt"
                            onClick={() =>
                              editReceipt(receipt)
                            }
                          >
                            <Pencil size={14} />
                          </button>
)}
{receiptPermission.delete && (
                          <button
                            type="button"
                            className="receipt-premium-action-button delete"
                            title="Delete Receipt"
                            disabled={receiptListLoading}
                            onClick={() =>
                              deleteReceipt(
                                receipt.id ||
                                receipt._id
                              )
                            }
                          >
                            <Trash2 size={14} />
                          </button>
)}
                        </div>
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>

        {/* ===================================================
            PAGINATION FOOTER
            =================================================== */}

        <div className="receipt-premium-pagination-footer">
          <div className="receipt-premium-pagination-info">
            Showing{" "}
            <strong>
              {receiptListStartRecord}
            </strong>{" "}
            to{" "}
            <strong>
              {receiptListEndRecord}
            </strong>{" "}
            of{" "}
            <strong>
              {receiptListTotalRecords}
            </strong>{" "}
            entries
          </div>

          <div className="receipt-premium-pagination-controls">
            <select
              value={
                receiptListRowsPerPage
              }
              disabled={
                receiptListLoading
              }
              onChange={(event) => {
                const nextLimit =
                  Number(
                    event.target.value
                  );

                setReceiptListRowsPerPage(
                  nextLimit
                );

                setReceiptListCurrentPage(
                  1
                );
              }}
            >
              <option value={10}>
                10
              </option>

              <option value={15}>
                15
              </option>

              <option value={20}>
                20
              </option>

              <option value={50}>
                50
              </option>
            </select>

            <button
              type="button"
              disabled={
                receiptListLoading ||
                receiptListCurrentPage <= 1
              }
              onClick={() =>
                setReceiptListCurrentPage(
                  (previousPage) =>
                    Math.max(
                      previousPage - 1,
                      1
                    )
                )
              }
            >
              <ChevronLeft size={15} />
            </button>

            {getReceiptPaginationPages().map(
              (pageNumber) => (
                <button
                  type="button"
                  key={pageNumber}
                  disabled={
                    receiptListLoading
                  }
                  className={
                    pageNumber ===
                      receiptListCurrentPage
                      ? "active"
                      : ""
                  }
                  onClick={() =>
                    setReceiptListCurrentPage(
                      pageNumber
                    )
                  }
                >
                  {pageNumber}
                </button>
              )
            )}

            <button
              type="button"
              disabled={
                receiptListLoading ||
                receiptListCurrentPage >=
                receiptListTotalPages
              }
              onClick={() =>
                setReceiptListCurrentPage(
                  (previousPage) =>
                    Math.min(
                      previousPage + 1,
                      receiptListTotalPages
                    )
                )
              }
            >
              <ChevronRight size={15} />
            </button>
          </div>
        </div>
      </div>
    </div>
  );

  const getCustomerBankName = (bank) =>
    bank.bankName || bank.BankName || bank.name || bank.accountName || "";

  const getCustomerBankParty = (bank) =>
    bank.partyName || bank.customerName || bank.accountName || bank.party || "";

  // Drawee banks are selectable for any customer; a bank master may have
  // been created with a different customer name or an older spelling.
  const filteredCustomerBanks = activeTransaction === "Collection Voucher" ? collectionLookups.customerBanks : customerBanks;

  const selectedPartyName = clean(receiptFormData.partyName);

  // The customer's other receipts are totalled by the server: the list on
  // screen only holds one page of them.
  const [receiptPartyFigures, setReceiptPartyFigures] = useState({});
  useEffect(() => {
    setReceiptPartyFigures({});
    const partyName = String(receiptFormData.partyName || "").trim(), partyCode = String(receiptFormData.partyId || "").trim();
    if (activeTransaction !== "Receipt" || !transactionFormMode?.Receipt || !partyName) return undefined;
    let current = true;
    const timer = setTimeout(async () => {
      try {
        const response = await secureFetch(`${API_URL}/transaction/receipt/party-summary?${new URLSearchParams({ partyCode, partyName })}`);
        const result = await response.json();
        if (current && response.ok && result.success) setReceiptPartyFigures(result.data || {});
      } catch (error) {
        console.error("Customer receipt figures error:", error);
      }
    }, 300);
    return () => { current = false; clearTimeout(timer); };
  }, [activeTransaction, transactionFormMode?.Receipt, receiptFormData.partyId, receiptFormData.partyName, editReceiptId]);
  const selectedPartyPendingBills = selectedPartyName ? pendingBills.filter((bill) => isBillOfParty(bill, { code: receiptFormData.partyId, name: receiptFormData.partyName })) : [];
  const receiptBottomSummary = {
    totalPendingAmount: selectedPartyPendingBills.reduce((sum, bill) => sum + Number(bill.balance || 0), 0),
    totalCollectedAmount: receiptPartyFigures.collected || 0,
    totalPendingBills: selectedPartyPendingBills.length,
    lastCollectionAmount: receiptPartyFigures.lastAmount || 0,
    lastCollectionDate: receiptPartyFigures.lastDate || "-",
    lastPaymentAgainstBillNo: receiptPartyFigures.lastBillNo || "-",
  };
  // =========================================================
  // RECEIPT BANK/CASH OPTIONS
  // ONLY ACCOUNT GROUP = BANK ACCOUNTS
  // =========================================================

  const normalizeBankValue = (value) =>
    String(value ?? "")
      .trim()
      .toLowerCase()
      .replace(/\s+/g, " ");

  const getBankAccountName = (account) =>
    account.accountName ||
    account.AccountName ||
    account.acName ||
    account.AcName ||
    account.bankName ||
    account.BankName ||
    account.name ||
    "";

  const getAccountGroupName = (account) =>
    account.accountGroup ||
    account.accountGroupName ||
    account.AccountGroup ||
    account.AccountGroupName ||
    account.groupName ||
    account.GroupName ||
    account.group ||
    account.acGroup ||
    account.AcGroup ||
    "";

  /*
   * Only records whose account group is BANK ACCOUNTS
   * will pass this filter.
   */
  const isBankAccountGroup = (account) => {
    const groupName = normalizeBankValue(
      getAccountGroupName(account)
    );

    return (
      groupName === "bank accounts" ||
      groupName === "bank account"
    );
  };

  const bankCashAccounts = [
    ...((activeTransaction === "Collection Voucher" ? collectionLookups.otherAccounts : otherAccounts) || []),
    ...(accounts || [])
  ]
    .filter(isBankAccountGroup)
    .filter((account) =>
      Boolean(
        String(getBankAccountName(account)).trim()
      )
    )
    .filter((account, index, allAccounts) => {
      const currentCode = normalizeBankValue(
        account.accountCode ||
        account.AccountCode ||
        account.acCode ||
        account.AcCode ||
        ""
      );

      const currentName = normalizeBankValue(
        getBankAccountName(account)
      );

      return (
        index ===
        allAccounts.findIndex((item) => {
          const itemCode = normalizeBankValue(
            item.accountCode ||
            item.AccountCode ||
            item.acCode ||
            item.AcCode ||
            ""
          );

          const itemName = normalizeBankValue(
            getBankAccountName(item)
          );

          if (currentCode && itemCode) {
            return currentCode === itemCode;
          }

          return currentName === itemName;
        })
      );
    })
    .sort((first, second) =>
      getBankAccountName(first).localeCompare(
        getBankAccountName(second)
      )
    );

  const getBankAccountCode = (account) =>
    account.accountCode ||
    account.AccountCode ||
    account.acCode ||
    account.AcCode ||
    "";

  const resolveBankCashAccountName = (value) => {
    const normalizedValue = normalizeBankValue(value);
    if (!normalizedValue || normalizedValue === "cash") return value || "";
    const matchedAccount = [
      ...(otherAccounts || []),
      ...(accounts || [])
    ].find((account) =>
      normalizeBankValue(getBankAccountCode(account)) === normalizedValue ||
      normalizeBankValue(getBankAccountName(account)) === normalizedValue
    );
    if (!matchedAccount) return value;
    return /cash/i.test(getAccountGroupName(matchedAccount) || getBankAccountName(matchedAccount))
      ? "Cash"
      : getBankAccountName(matchedAccount);
  };

  const loadPDCDocketGrid = (
    formData = pdcDocketFormData,
    { debounced = false } = {}
  ) => {
    const houseBank = String(
      formData.houseBank || formData.houseBankName || formData.bankName || ""
    ).trim();
    const fromDate = String(formData.fromDate || "").trim();
    const toDate = String(formData.toDate || "").trim();
    pdcDocketClearingDateRef.current = formData.clearingDate || "";

    cancelPDCDocketChequeLoad();
    setPDCDocketItems([]);
    setPDCDocketFormData((previous) => ({
      ...previous,
      totalAmount: "0.00",
      totalCheques: "0",
    }));

    if (!houseBank || !fromDate || !toDate) {
      setPDCDocketChequesStatus("idle");
      setPDCDocketChequesMessage("Choose a House Bank and a cheque date range to load cheques.");
      return Promise.resolve([]);
    }

    if (fromDate > toDate) {
      setPDCDocketChequesStatus("error");
      setPDCDocketChequesMessage("From Cheque Date must be on or before To Cheque Date.");
      return Promise.resolve([]);
    }

    const requestId = ++pdcChequeLoadRequestRef.current;
    setPDCDocketChequesStatus("loading");
    setPDCDocketChequesMessage("");

    const requestCheques = async () => {
      const controller = new AbortController();
      pdcChequeLoadControllerRef.current = controller;

      try {
        const query = new URLSearchParams({ houseBank, fromDate, toDate });
        if (formData.houseBankId) query.set("houseBankId", formData.houseBankId);
        if (editPDCDocketId) query.set("docketId", editPDCDocketId);
        if (formData.clearingType) query.set("clearingType", formData.clearingType);
        if (formData.clearingDate) query.set("clearingDate", formData.clearingDate);

        const response = await secureFetch(
          `${API_URL}/transaction/pdc-docket/eligible-cheques?${query.toString()}`,
          { signal: controller.signal, cache: "no-store" }
        );
        const result = await response.json();

        if (!response.ok || result.success === false) {
          throw new Error(result.message || "Unable to load PDC cheques.");
        }
        if (requestId !== pdcChequeLoadRequestRef.current) return [];

        const rows = Array.isArray(result.data) ? result.data : [];
        const numberedRows = rows.map((row, index) => ({
          ...row,
          srNo: index + 1,
          clearingDate: pdcDocketClearingDateRef.current,
          selected: false,
        }));

        setPDCDocketItems(numberedRows);
        setPDCDocketChequesStatus("ready");
        setPDCDocketChequesMessage(
          numberedRows.length
            ? `${numberedRows.length} matching cheque${numberedRows.length === 1 ? "" : "s"} loaded. Select the cheques to include in this docket.`
            : "No matching cheques were found for the selected bank, date range and clearing type."
        );
        return numberedRows;
      } catch (error) {
        if (error.name === "AbortError" || requestId !== pdcChequeLoadRequestRef.current) return [];
        console.error("LOAD PDC DOCKET GRID ERROR =", error);
        setPDCDocketItems([]);
        setPDCDocketChequesStatus("error");
        setPDCDocketChequesMessage(error.message || "Unable to load PDC cheques.");
        return [];
      } finally {
        if (requestId === pdcChequeLoadRequestRef.current) {
          pdcChequeLoadControllerRef.current = null;
        }
      }
    };

    if (debounced) {
      pdcChequeLoadTimerRef.current = window.setTimeout(() => {
        pdcChequeLoadTimerRef.current = null;
        requestCheques();
      }, 180);
      return Promise.resolve([]);
    }

    return requestCheques();
  };
  /* =========================================================
     PDC DOCKET CHEQUE SELECTION
     ========================================================= */

  const recalculatePDCDocketSelection = (
    rows
  ) => {
    const safeRows =
      Array.isArray(rows)
        ? rows
        : [];

    const selectedRows =
      safeRows.filter(
        (row) => row.selected === true
      );

    const totalAmount =
      selectedRows.reduce(
        (total, row) =>
          total +
          (Number(row.amount) || 0),
        0
      );

    setPDCDocketFormData(
      (previous) => ({
        ...previous,

        totalCheques:
          String(selectedRows.length),

        totalAmount:
          totalAmount.toFixed(2)
      })
    );
  };

  const runPdcAction = async (path, body, onSuccess) => {
    if (pdcActionInFlight.current) return;
    pdcActionInFlight.current = true;
    setPdcActionPending(true);
    try {
      const response = await secureFetch(`${API_URL}/transaction/pdc-docket/${path}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      const result = await response.json();
      if (!response.ok || !result.success) throw new Error(result.message || "Unable to update the cheque lifecycle.");
      await onSuccess();
    } catch (error) {
      alertFailed(error.message);
    } finally {
      pdcActionInFlight.current = false;
      setPdcActionPending(false);
    }
  };

  const verifyPdcCheques = async (rows) => {
    const references = rows.map(row => `receipt ${row.receiptNo}, cheque ${row.chequeNo}`).join("\n");
    const reason = await appPrompt({
      title: "Verify physical cheques",
      message: `Confirm that each physical cheque below is in hand and has never been deposited, cleared or returned. Enter the verification reason (at least 8 characters).\n\n${references}`,
      defaultValue: "",
      cancelText: "Cancel",
      confirmText: "Verify",
    });
    if (!reason?.trim()) return;
    return runPdcAction("legacy-cheques/verify", {
      receiptIds: rows.map(row => row.receiptId), confirmedHeld: true, reason,
    }, async () => {
      alertDone(`${rows.length} cheque(s) verified.`);
      await loadPDCDocketGrid();
    });
  };

  const presentPdcDocket = async (docket) => {
    const presentedDate = await appPrompt({
      title: "Mark docket as presented",
      message: "Choose the date this docket was presented to the bank.",
      inputType: "date",
      defaultValue: docket.depositDate || businessDateIST(),
      cancelText: "Cancel",
      confirmText: "Continue",
    });
    if (presentedDate === null) return;
    if (!/^\d{4}-\d{2}-\d{2}$/.test(presentedDate)) return alert("Choose the presented date.");
    return runPdcAction(`${docket._id}/present`, { presentedDate }, async () => {
      alertDone(`PDC Docket ${voucherLabel(docket.docSeries, docket.docVNo)} marked as presented on ${presentedDate}.`);
      await loadPDCDocketList({
        page: pdcDocketListCurrentPage, limit: pdcDocketListRowsPerPage,
        search: pdcDocketListSearchDebounced, filters: pdcDocketAppliedFilters,
      });
    });
  };

  const handlePDCDocketChequeSelect = (
    rowIndex
  ) => {
    setPDCDocketItems(
      (previousRows) => {
        const updatedRows =
          previousRows.map(
            (row, index) =>
              index === rowIndex && row.selectable !== false
                ? {
                  ...row,
                  selected:
                    !row.selected
                }
                : row
          );

        recalculatePDCDocketSelection(
          updatedRows
        );

        return updatedRows;
      }
    );
  };

  const handlePDCDocketSelectAll = () => {
    setPDCDocketItems(
      (previousRows) => {
        const allCurrentlySelected =
          previousRows.some(row => row.selectable !== false) &&
          previousRows.every(row => row.selectable === false || row.selected === true);

        const updatedRows =
          previousRows.map(
            (row) => ({
              ...row,

              selected:
                row.selectable !== false && !allCurrentlySelected
            })
          );

        recalculatePDCDocketSelection(
          updatedRows
        );

        return updatedRows;
      }
    );
  };
  // Receipt Form
  // ======================================================
  // RECEIPT FORM - BILLING STYLE UI
  // ======================================================
  const renderReceiptForm = () => (
    <div className="receipt-billing-page" data-erp-editable-form="receipt">
      {/* ================= HEADER ================= */}
      <div className="receipt-billing-topbar">
        <div className="receipt-billing-title-wrap">
          <h2>Receipt Entry</h2>

          <span className="receipt-billing-badge">
            {isFormReadOnly ? "View Receipt" : editReceiptId ? "Edit Receipt" : "New Receipt"}
          </span>
        </div>

        <div className="receipt-billing-header-actions">
          <button
            type="button"
            className="receipt-save-main-btn"
            onClick={() => runTransactionSave(saveReceipt)}
            disabled={transactionSaveBusy}
          >
            <Save size={14} /> {editReceiptId ? "Update" : "Save"}
          </button>

          <button
            type="button"
            className="erp-form-cancel-button"
            disabled={transactionSaveBusy}
            onClick={() => requestTransactionFormExit(() => {
              resetReceiptForm();
              openTransactionList("Receipt");
            })}
          >
            <X size={14} /> Cancel
          </button>
        </div>
      </div>

      {/* ================= RECEIPT HEADER ================= */}
      <section className="receipt-billing-section receipt-header-section">
        <div className="receipt-section-heading">
          <span className="receipt-section-dot" />
          <h3>Receipt Information</h3>

          <div className="receipt-header-status">
            <span>
              Receipt No:
              <strong>{receiptFormData.rno || "-"}</strong>
            </span>

            <span>
              Mode:
              <strong>{receiptFormData.bankCash || "-"}</strong>
            </span>
          </div>
        </div>

        <div className="receipt-header-grid receipt-header-two-rows">
          {/* ================= FIRST ROW ================= */}

          <div className="receipt-field">
            <label>
              Receipt Date <span>*</span>
            </label>

            <input
              type="date"
              name="receiptDate"
              value={receiptFormData.receiptDate || ""}
              onChange={handleReceiptInput}
            />
          </div>

          <div className="receipt-field">
            <label>Receipt Series</label>

            <input
              type="text"
              name="receiptSeries"
              list="receipt-series-options"
              maxLength={10}
              autoComplete="off"
              placeholder="REC"
              value={receiptFormData.receiptSeries || ""}
              readOnly={Boolean(editReceiptId)}
              onChange={(event) => {
                const receiptSeries = event.target.value.toUpperCase();
                setReceiptFormData((previous) => ({ ...previous, receiptSeries }));
              }}
            />
            <datalist id="receipt-series-options">
              {receiptSeriesList.options.map((series) => <option key={series} value={series} />)}
            </datalist>
          </div>

          <div className="receipt-field">
            <label>
              RNo <span>*</span>
            </label>

            <input
              type="text"
              inputMode="numeric"
              name="rno"
              value={
                receiptFormData.rno || ""
              }
              readOnly={
                autoVoucherNo === true ||
                Boolean(editReceiptId)
              }
              placeholder={
                autoVoucherNo === true
                  ? "Auto generated"
                  : "Enter receipt number"
              }
              onChange={(event) => {
                if (
                  autoVoucherNo === true ||
                  editReceiptId
                ) {
                  return;
                }

                setReceiptFormData(
                  (previous) => ({
                    ...previous,
                    rno: cleanVoucherNumber(
                      event.target.value
                    ),
                  })
                );
              }}
            />
          </div>

          <div className="receipt-field">
            <label>Bill Series</label>

            <input
              type="text"
              name="billSeries"
              value={receiptFormData.billSeries || ""}
              onChange={handleReceiptInput}
              onKeyDown={handleReceiptBillKeyDown}
              placeholder="Enter series"
            />
          </div>

          <div className="receipt-field">
            <label>Bill No</label>

            <input
              type="text"
              name="billNo"
              value={receiptFormData.billNo || ""}
              onChange={handleReceiptInput}
              onKeyDown={handleReceiptBillKeyDown}
              placeholder="Enter bill no"
            />
          </div>

          <div className="receipt-field receipt-party-field party-search-box">
            <label>
              Party Name <span>*</span>
              {receiptFormData.partyId && <small className="receipt-party-code"> {receiptFormData.partyId}</small>}
            </label>

            <input
              type="text"
              name="partyName"
              value={receiptFormData.partyName || ""}
              onChange={handlePartyTyping}
              onKeyDown={handlePartyKeyDown}
              onFocus={(event) => {
                const value = event.target.value;

                if (String(value || "").trim()) {
                  handlePartyTyping({
                    target: {
                      name: "partyName",
                      value
                    }
                  });
                }
              }}
              onBlur={() => {
                setTimeout(() => {
                  setPartySuggestions([]);
                  setPartyNotFound(false);
                  setPartySearchActive(false);
                  setActivePartySuggestionIndex(-1);
                }, 180);
              }}
              placeholder="Search party"
              autoComplete="off"
            />

            {partySearchActive && partySuggestions.length > 0 && (
              <div className="receipt-party-dropdown">
                {partySuggestions.map((party, index) => (
                  <button
                    type="button"
                    key={party.code || party.name}
                    className={`receipt-party-option ${index === activePartySuggestionIndex
                      ? "active"
                      : ""
                      }`}
                    onMouseEnter={() =>
                      setActivePartySuggestionIndex(index)
                    }
                    onMouseDown={(event) => {
                      event.preventDefault();
                      event.stopPropagation();
                      selectParty(party);
                    }}
                  >
                    <strong>{party.name}</strong>

                    <span>{[party.code, party.pending ? `${party.pending} Pending Bill(s)` : "No pending bills"].filter(Boolean).join(" · ")}</span>
                  </button>
                ))}
              </div>
            )}

            {partySearchActive &&
              partyNotFound &&
              partySuggestions.length === 0 && (
                <div className="receipt-party-dropdown">
                  <div className="receipt-party-empty">
                    No customer found
                  </div>
                </div>
              )}
          </div>

          <div className="receipt-field">
            <label>Salesman</label>

            <select
              name="salesman"
              value={receiptFormData.salesman || ""}
              disabled={receiptFormData.receiptSource === "SETTLE_LOAD"}
              onChange={handleReceiptInput}
            >
              <option value="">Select Salesman</option>
              {receiptFormData.salesman && !(salesmen || []).some((salesman) =>
                String(
                  salesman.salesmanName ||
                  salesman.name ||
                  salesman.salesmanCode ||
                  salesman.code ||
                  ""
                ).trim().toLowerCase() ===
                String(receiptFormData.salesman).trim().toLowerCase()
              ) && (
                <option value={receiptFormData.salesman}>
                  {receiptFormData.salesman}
                </option>
              )}

              {(salesmen || []).map((salesman, index) => {
                const value =
                  salesman.salesmanName ||
                  salesman.name ||
                  salesman.salesmanCode ||
                  salesman.code ||
                  "";

                if (!value) return null;

                return (
                  <option
                    key={
                      salesman._id ||
                      salesman.id ||
                      `${value}-${index}`
                    }
                    value={value}
                  >
                    {value}
                  </option>
                );
              })}
            </select>
          </div>

          {/* ================= SECOND ROW ================= */}

          <div className="receipt-field">
            <label>
              Bank/Cash <span>*</span>
            </label>

            <select
              name="bankCash"
              value={receiptFormData.bankCash}
              onChange={handleReceiptInput}
            >
              <option value="">Select</option>
              <option value="Cash">Cash</option>

              {bankCashAccounts.map((account, index) => {
                const accountName =
                  getBankAccountName(account);

                return (
                  <option
                    key={
                      account._id ||
                      account.id ||
                      account.accountCode ||
                      index
                    }
                    value={accountName}
                  >
                    {accountName}
                  </option>
                );
              })}
            </select>
          </div>

          {!/^cash$/i.test(String(receiptFormData.bankCash || "").trim()) && receiptFormData.bankCash && (
            <div className="receipt-field">
              <label>
                Payment Mode <span>*</span>
              </label>

              <select
                name="receiptMode"
                value={receiptFormData.receiptMode || ""}
                onChange={handleReceiptInput}
                required
              >
                <option value="">Select Payment Mode</option>
                <option value="Cheque">Cheque</option>
                <option value="UPI">UPI</option>
                <option value="NEFT">NEFT</option>
                <option value="RTGS">RTGS</option>
                <option value="IMPS">IMPS</option>
                <option value="Bank Transfer">Bank Transfer</option>
                <option value="Debit/Credit Card">Debit/Credit Card</option>
                <option value="Other">Other</option>
              </select>
            </div>
          )}

          <div className="receipt-field">
            <label>
              Receipt Amount <span>*</span>
            </label>

            <input
              type="number"
              min="0"
              step="0.01"
              name="receiptAmount"
              value={receiptFormData.receiptAmount || ""}
              onChange={handleReceiptInput}
              placeholder="0.00"
              className="receipt-number-input"
            />
          </div>

          {receiptFormData.bankCash && receiptFormData.receiptMode && !/^(cash|cheque)$/i.test(receiptFormData.receiptMode) && (
            <div className="receipt-field">
              <label>Transaction Reference</label>
              <input
                type="text"
                name="transactionNo"
                maxLength={60}
                autoComplete="off"
                value={receiptFormData.transactionNo || ""}
                onChange={handleReceiptInput}
                placeholder={/card/i.test(receiptFormData.receiptMode) ? "Approval / slip no (never the card number)" : "UTR / transaction no"}
              />
            </div>
          )}

          {String(receiptFormData.receiptMode || "") === "Cheque" && <><div className="receipt-field">
            <label>Cheque / Reference No</label>

            <input
              type="text"
              name="chequeNo"
              value={receiptFormData.chequeNo || ""}
              onChange={handleReceiptInput}
              disabled={receiptFormData.bankCash === "Cash"}
              placeholder=""
            />
          </div>

          <div className="receipt-field">
            <label>Cheque Date</label>

            <input
              type="date"
              name="chequeDate"
              value={receiptFormData.chequeDate || ""}
              onChange={handleReceiptInput}
              disabled={receiptFormData.bankCash === "Cash"}
            />
          </div>

          <div className="receipt-field">
            <label>Drawer Bank</label>

            <select
              name="drawerBank"
              value={
                receiptFormData.drawerBank ||
                receiptFormData.drawerBankName ||
                ""
              }
              onChange={(event) => {
                const selectedBankName =
                  event.target.value;

                const selectedBank =
                  filteredCustomerBanks.find(
                    (bank) =>
                      getCustomerBankName(bank) ===
                      selectedBankName
                  );

                setReceiptFormData(
                  (previous) => ({
                    ...previous,

                    drawerBank:
                      selectedBankName,

                    drawerBankName:
                      selectedBankName,

                    drawerBankId:
                      selectedBank?._id ||
                      selectedBank?.id ||
                      selectedBank?.bankId ||
                      ""
                  })
                );
              }}
              disabled={
                receiptFormData.bankCash ===
                "Cash"
              }
            >
              <option value="">
                Select Customer Bank
              </option>

              {filteredCustomerBanks.map(
                (bank, index) => {
                  const bankName =
                    getCustomerBankName(bank);

                  if (!bankName) {
                    return null;
                  }

                  return (
                    <option
                      key={
                        bank._id ||
                        bank.id ||
                        `${bankName}-${index}`
                      }
                      value={bankName}
                    >
                      {bankName}
                    </option>
                  );
                }
              )}
            </select>
          </div>

          <div className="receipt-field">
            <label>MICR</label>

            <input
              type="text"
              name="micr"
              value={receiptFormData.micr || ""}
              onChange={handleReceiptInput}
              disabled={receiptFormData.bankCash === "Cash"}
              placeholder=""
            />
          </div></>}
        </div>
      </section>

      {/* ================= BILL ADJUSTMENT GRID ================= */}
      <section className="receipt-billing-section receipt-grid-section">
        <div className="receipt-grid-toolbar">
          <div className="receipt-grid-title">
            <span className="receipt-section-dot" />
            <h3>Bill Adjustment</h3>
          </div>

          <div className="receipt-grid-toolbar-right">
            <span>
              Total Bills:
              <strong>{receiptItems.length}</strong>
            </span>

            <span>
              Receipt Amount:
              <strong>
                ₹
                {Number(
                  receiptFormData.receiptAmount || 0
                ).toFixed(2)}
              </strong>
            </span>
          </div>
        </div>

        {!isFormReadOnly && receiptSummary.totalAdjusted > (Number(receiptFormData.receiptAmount) || 0) + 0.004 && (
          <div className="receipt-allocation-notice" role="alert">
            Bills are adjusted by ₹{Number(receiptSummary.totalAdjusted).toFixed(2)}, more than the receipt amount. Correct them below, or
            <button type="button" onClick={() => {
              const rows = distributeReceiptAmountToBills(receiptItems.map((item) => ({ ...item, billSeries: item.trnSeries, billNo: item.trnNo, adjusted: item.adjustAmt, balance: Math.max(roundPaymentAmount(Number(item.amount || 0) - Number(item.adjustAmt || 0)), 0) })), receiptFormData.receiptAmount);
              receiptAllocationKept.current = false;
              setReceiptItems(rows);
              calculateReceiptSummary(rows);
              markTransactionFormDirty();
            }}>adjust them again in list order</button>
            (this removes the discounts entered).
          </div>
        )}

        <div className="receipt-bill-table-scroll">
          <table className="receipt-bill-table">
            <thead>
              <tr>
                <th className="receipt-col-sr">#</th>
                <th>Trn Series</th>
                <th>Trn No</th>
                <th>Trn Date</th>
                <th className="receipt-align-right">
                  Bill Amount
                </th>
                <th className="receipt-align-right">
                  Previous Adjust
                </th>
                <th className="receipt-align-right">
                  Balance Amount
                </th>
                <th>Now Adjust</th>
                <th>Discount %</th>
                <th className="receipt-align-right">
                  Discount Amount
                </th>
                <th className="receipt-col-remark">
                  Remark
                </th>
              </tr>
            </thead>

            <tbody>
              {receiptItems.length === 0 ? (
                <tr>
                  <td
                    colSpan="11"
                    className="receipt-table-empty"
                  >
                    Select a party or enter Bill Series and Bill
                    No to load pending bills.
                  </td>
                </tr>
              ) : (
                receiptItems.map((item, index) => (
                  <tr key={item.id || index}>
                    <td className="receipt-col-sr">
                      {index + 1}
                    </td>

                    <td>{item.trnSeries || "-"}</td>

                    <td>{item.trnNo || "-"}</td>

                    <td>{item.trnDate || "-"}</td>

                    <td className="receipt-align-right receipt-readonly-value">
                      ₹{Number(item.amount || 0).toFixed(2)}
                    </td>

                    <td className="receipt-align-right receipt-readonly-value">
                      ₹{Number(item.adjustAmt || 0).toFixed(2)}
                    </td>

                    <td className="receipt-align-right receipt-balance-value">
                      ₹{Number(item.balanceAmt || 0).toFixed(2)}
                    </td>

                    <td>
                      <input
                        type="number"
                        min="0"
                        step="0.01"
                        className="receipt-table-number-input"
                        value={item.nowAdjust ?? ""}
                        onChange={(event) =>
                          updateReceiptItem(
                            index,
                            "nowAdjust",
                            event.target.value
                          )
                        }
                        onBlur={(event) => {
                          if (event.target.value === "") {
                            updateReceiptItem(
                              index,
                              "nowAdjust",
                              0
                            );
                          }
                        }}
                      />
                    </td>

                    <td>
                      <input
                        type="number"
                        min="0"
                        step="0.01"
                        className="receipt-table-number-input"
                        value={item.discount ?? ""}
                        onChange={(event) =>
                          updateReceiptItem(
                            index,
                            "discount",
                            event.target.value
                          )
                        }
                      />
                    </td>

                    <td className="receipt-align-right receipt-discount-value">
                      ₹
                      {Number(
                        item.discAmount ??
                        item.discAmt ??
                        0
                      ).toFixed(2)}
                    </td>

                    <td>
                      <input
                        type="text"
                        className="receipt-table-remark-input"
                        value={item.remark || ""}
                        onChange={(event) =>
                          updateReceiptItem(
                            index,
                            "remark",
                            event.target.value
                          )
                        }
                        placeholder="Remark"
                      />
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>

        <div className="receipt-grid-footer">
          <div className="receipt-grid-footer-left">
            <span>
              Total Items:
              <strong>{receiptItems.length}</strong>
            </span>
          </div>

          <div className="receipt-grid-footer-right">
            <span>
              Adjusted:
              <strong>
                ₹
                {Number(
                  receiptSummary.totalAdjusted || 0
                ).toFixed(2)}
              </strong>
            </span>

            <span>
              Discount:
              <strong>
                ₹
                {Number(
                  receiptSummary.totalDiscount || 0
                ).toFixed(2)}
              </strong>
            </span>
          </div>
        </div>
      </section>

      {/* ================= SUMMARY ================= */}
      {/* ================= RECEIPT SUMMARY ================= */}
      <section className="receipt-invoice-summary">
        <div className="receipt-invoice-summary-header">
          <div className="receipt-invoice-summary-title">
            <span className="receipt-invoice-summary-dot" />
            <h3>Receipt Summary</h3>
          </div>

          <div className="receipt-invoice-summary-right">
            <span>
              Party:
              <strong>
                {receiptFormData.partyName || "Not selected"}
              </strong>
            </span>
          </div>
        </div>

        <div className="receipt-invoice-summary-cards">
          <div className="receipt-invoice-summary-card">
            <span>Receipt Amount</span>
            <strong>
              ₹
              {Number(
                receiptFormData.receiptAmount || 0
              ).toFixed(2)}
            </strong>
          </div>

          <div className="receipt-invoice-summary-card">
            <span>Total Adjusted</span>
            <strong>
              ₹
              {Number(
                receiptSummary.totalAdjusted || 0
              ).toFixed(2)}
            </strong>
          </div>

          <div className="receipt-invoice-summary-card receipt-invoice-summary-red">
            <span>Total Discount</span>
            <strong>
              -₹
              {Number(
                receiptSummary.totalDiscount || 0
              ).toFixed(2)}
            </strong>
          </div>

          <div className="receipt-invoice-summary-card receipt-invoice-summary-orange">
            <span>Unadjusted Balance</span>
            <strong>
              ₹
              {Math.max((Number(receiptFormData.receiptAmount) || 0) - (Number(receiptSummary.totalAdjusted) || 0), 0).toFixed(2)}
            </strong>
          </div>

          <div className="receipt-invoice-summary-card">
            <span>Pending Amount</span>
            <strong>
              ₹
              {Number(
                receiptBottomSummary.totalPendingAmount || 0
              ).toFixed(2)}
            </strong>
          </div>

          <div className="receipt-invoice-summary-card">
            <span>Collected Amount</span>
            <strong>
              ₹
              {Number(
                receiptBottomSummary.totalCollectedAmount || 0
              ).toFixed(2)}
            </strong>
          </div>

          <div className="receipt-invoice-summary-card">
            <span>Pending Bills</span>
            <strong>
              {receiptBottomSummary.totalPendingBills || 0}
            </strong>
          </div>

          <div className="receipt-invoice-summary-card">
            <span>Last Collection</span>
            <strong>
              ₹
              {Number(
                receiptBottomSummary.lastCollectionAmount || 0
              ).toFixed(2)}
            </strong>
          </div>

          <div className="receipt-invoice-summary-card">
            <span>Last Collection Date</span>
            <strong>
              {receiptBottomSummary.lastCollectionDate || "-"}
            </strong>
          </div>

          <div className="receipt-invoice-summary-card receipt-invoice-summary-blue">
            <span>Net Receipt</span>
            <strong>
              ₹
              {Number(
                receiptSummary.totalAdjusted || 0
              ).toFixed(2)}
            </strong>
          </div>
        </div>

        <div className="receipt-invoice-summary-narration-row">
          <input
            type="text"
            name="narration"
            value={receiptFormData.narration || ""}
            onChange={handleReceiptInput}
            placeholder="Enter narration"
          />

          <div className="receipt-invoice-summary-meta">
            <span>
              Last Bill:
              <strong>
                {receiptBottomSummary.lastPaymentAgainstBillNo || "-"}
              </strong>
            </span>

            <span>
              Bills:
              <strong>{receiptItems.length}</strong>
            </span>
          </div>
        </div>
      </section>

      {/* ================= BOTTOM ACTIONS ================= */}

    </div>
  );

  /* =========================================================
   JOURNAL VOUCHER FILTERING AND PAGINATION
   ========================================================= */

  const journalList = useVoucherList({
    path: "/p0/journal-voucher/list", open: activeTransaction === "Journal Voucher" && !transactionFormMode?.["Journal Voucher"],
    page: journalListCurrentPage, limit: journalListRowsPerPage, search: journalListSearch, filters: journalAppliedFilters,
  });
  const paginatedJournalList = journalList.data;
  const getJournalTotals = (journal) => {
    const summary = journal.summary || {};
    const lines = journal.lines || journal.items || [];
    return {
      totalDr: Number(summary.totalDr ?? journal.totalDr ?? lines.reduce((sum, line) => sum + Number(line.debit ?? line.drAmount ?? 0), 0)) || 0,
      totalCr: Number(summary.totalCr ?? journal.totalCr ?? lines.reduce((sum, line) => sum + Number(line.credit ?? line.crAmount ?? 0), 0)) || 0,
    };
  };

  const journalActiveFilterCount = [
    journalAppliedFilters.fromDate,
    journalAppliedFilters.toDate,
    journalAppliedFilters.voucherNo,
    journalAppliedFilters.narration,
    journalAppliedFilters.balanceStatus,
  ].filter((value) =>
    String(value || "").trim()
  ).length;

  const journalTotalPages = journalList.pagination.totalPages;
  const journalSafePage = journalList.pagination.currentPage;
  const journalShowingFrom = journalList.pagination.startRecord;
  const journalShowingTo = journalList.pagination.endRecord;

  const getJournalPaginationPages = () => {
    const pages = [];

    const startPage = Math.max(
      1,
      journalSafePage - 2
    );

    const endPage = Math.min(
      journalTotalPages,
      journalSafePage + 2
    );

    for (
      let pageNumber = startPage;
      pageNumber <= endPage;
      pageNumber += 1
    ) {
      pages.push(pageNumber);
    }

    return pages;
  };

  useEffect(() => {
    setJournalListCurrentPage(1);
  }, [
    journalListSearch,
    journalListRowsPerPage,
  ]);

  // Journal List
  const renderJournalList = () => {
    const { today: todayJournalCount = 0, debit: totalDebitAmount = 0, credit: totalCreditAmount = 0, balanced: balancedJournalCount = 0, count: journalCount = 0 } = journalList.summary;
    const unbalancedJournalCount = journalCount - balancedJournalCount;

    const openNewJournalVoucher = () => {
      openTransactionEntry(
        "Journal Voucher"
      );

      if (journalItems.length === 0) {
        addJournalRow();
      }
    };

    return (
      <div className="erp-transaction-list-page journal-premium-list-page">
        <div className="journal-premium-heading">
          <div className="journal-premium-title">
            <h2>Journal Voucher List</h2>

            <p>
              Manage debit and credit journal
              voucher entries
            </p>
          </div>

          <div className="journal-heading-actions">
            {journalPermission.add && <button
              type="button"
              className="journal-main-button journal-add-button"
              onClick={openNewJournalVoucher}
            >
              <Plus size={16} />
              New Journal Voucher
            </button>}

            {journalPermission.export && exportButtons("Journal", "/p0/journal-voucher/list", { ...journalAppliedFilters, search: journalListSearch },
              "journal-main-button journal-excel-button", "journal-main-button journal-pdf-button", 16)}

            <button
              type="button"
              className="journal-main-button journal-print-button"
              onClick={() => window.print()}
            >
              <Printer size={16} />
              Print List
            </button>
          </div>
        </div>

        <div className="journal-summary-grid">
          <div className="journal-summary-card">
            <div className="journal-summary-icon blue">
              <CalendarDays size={20} />
            </div>

            <div className="journal-summary-content">
              <span>Today's Journals</span>

              <strong>
                {todayJournalCount}
              </strong>

              <small>
                {new Date().toLocaleDateString(
                  "en-GB"
                )}
              </small>
            </div>
          </div>

          <div className="journal-summary-card">
            <div className="journal-summary-icon violet">
              <BookOpen size={20} />
            </div>

            <div className="journal-summary-content">
              <span>Total Journals</span>

              <strong>
                {journalCount}
              </strong>

              <small>Filtered records</small>
            </div>
          </div>

          <div className="journal-summary-card">
            <div className="journal-summary-icon red">
              <ArrowUpRight size={20} />
            </div>

            <div className="journal-summary-content">
              <span>Total Debit</span>

              <strong>
                ₹
                {totalDebitAmount.toLocaleString(
                  "en-IN",
                  {
                    minimumFractionDigits: 2,
                    maximumFractionDigits: 2,
                  }
                )}
              </strong>

              <small>Filtered records</small>
            </div>
          </div>

          <div className="journal-summary-card">
            <div className="journal-summary-icon green">
              <ArrowDownLeft size={20} />
            </div>

            <div className="journal-summary-content">
              <span>Total Credit</span>

              <strong>
                ₹
                {totalCreditAmount.toLocaleString(
                  "en-IN",
                  {
                    minimumFractionDigits: 2,
                    maximumFractionDigits: 2,
                  }
                )}
              </strong>

              <small>Filtered records</small>
            </div>
          </div>

          <div className="journal-summary-card">
            <div
              className={`journal-summary-icon ${unbalancedJournalCount > 0
                ? "orange"
                : "cyan"
                }`}
            >
              {unbalancedJournalCount > 0 ? (
                <TriangleAlert size={20} />
              ) : (
                <CircleCheck size={20} />
              )}
            </div>

            <div className="journal-summary-content">
              <span>
                {unbalancedJournalCount > 0
                  ? "Unbalanced"
                  : "Balanced Journals"}
              </span>

              <strong>
                {unbalancedJournalCount > 0
                  ? unbalancedJournalCount
                  : balancedJournalCount}
              </strong>

              <small>
                {unbalancedJournalCount > 0
                  ? "Needs verification"
                  : "Debit equals credit"}
              </small>
            </div>
          </div>
        </div>

        <div className="journal-list-toolbar">
          <div className="journal-search-box">
            <Search size={16} />

            <input
              type="text"
              value={journalListSearch}
              placeholder="Search voucher, date or narration..."
              onChange={(event) =>
                setJournalListSearch(
                  event.target.value
                )
              }
            />

            {journalListSearch && (
              <button
                type="button"
                className="journal-clear-search"
                onClick={() =>
                  setJournalListSearch("")
                }
              >
                ×
              </button>
            )}
          </div>

          <button
            type="button"
            className={`journal-filter-toggle ${journalFiltersVisible
              ? "active"
              : journalActiveFilterCount > 0
                ? "has-active-filters"
                : ""
              }`}
            aria-expanded={journalFiltersVisible}
            onClick={() =>
              setJournalFiltersVisible(
                (previous) => !previous
              )
            }
          >
            <SlidersHorizontal size={16} />
            Apply Filter

            {journalActiveFilterCount > 0 && (
              <span className="journal-filter-count">
                {journalActiveFilterCount}
              </span>
            )}

            <ChevronDown
              size={15}
              className={
                journalFiltersVisible
                  ? "journal-filter-chevron open"
                  : "journal-filter-chevron"
              }
            />
          </button>
        </div>

        {journalFiltersVisible && (
          <div className="journal-filter-panel">
            <div className="journal-filter-field">
              <label>From Date</label>

              <input
                type="date"
                value={
                  journalDraftFilters.fromDate
                }
                onChange={(event) =>
                  handleJournalDraftFilterChange(
                    "fromDate",
                    event.target.value
                  )
                }
              />
            </div>

            <div className="journal-filter-field">
              <label>To Date</label>

              <input
                type="date"
                value={
                  journalDraftFilters.toDate
                }
                onChange={(event) =>
                  handleJournalDraftFilterChange(
                    "toDate",
                    event.target.value
                  )
                }
              />
            </div>

            <div className="journal-filter-field">
              <label>Voucher No</label>

              <input
                type="text"
                value={
                  journalDraftFilters.voucherNo
                }
                placeholder="Enter voucher no"
                onChange={(event) =>
                  handleJournalDraftFilterChange(
                    "voucherNo",
                    event.target.value
                  )
                }
              />
            </div>

            <div className="journal-filter-field">
              <label>Narration</label>

              <input
                type="text"
                value={
                  journalDraftFilters.narration
                }
                placeholder="Enter narration"
                onChange={(event) =>
                  handleJournalDraftFilterChange(
                    "narration",
                    event.target.value
                  )
                }
              />
            </div>

            <div className="journal-filter-field">
              <label>Balance Status</label>

              <select
                value={
                  journalDraftFilters.balanceStatus
                }
                onChange={(event) =>
                  handleJournalDraftFilterChange(
                    "balanceStatus",
                    event.target.value
                  )
                }
              >
                <option value="">
                  All Journals
                </option>

                <option value="balanced">
                  Balanced
                </option>

                <option value="unbalanced">
                  Unbalanced
                </option>
              </select>
            </div>

            <div className="journal-filter-actions">
              <button
                type="button"
                className="journal-filter-clear"
                onClick={
                  clearJournalListFilters
                }
              >
                Clear
              </button>

              <button
                type="button"
                className="journal-filter-apply"
                onClick={
                  applyJournalListFilters
                }
              >
                <SlidersHorizontal size={15} />
                Apply Filter
              </button>
            </div>
          </div>
        )}

        <div className="journal-table-card">
          <div className="journal-table-scroll">
            <table className="journal-premium-table">
              <thead>
                <tr>
                  <th className="journal-sr-column">
                    SrNo
                  </th>

                  <th>Voucher No</th>
                  <th>Voucher Date</th>
                  <th>Narration</th>

                  <th className="journal-amount-column">
                    Total Debit
                  </th>

                  <th className="journal-amount-column">
                    Total Credit
                  </th>

                  <th className="journal-amount-column">
                    Difference
                  </th>

                  <th>Status</th>

                  <th className="journal-actions-column">
                    Actions
                  </th>
                </tr>
              </thead>

              <tbody>
                {journalList.status === "error" ? (
                  <tr><td colSpan="9" className="journal-empty-cell"><strong>{journalList.error}</strong><button type="button" className="list-retry-button" onClick={journalList.reload}>Try again</button></td></tr>
                ) : ["idle", "loading"].includes(journalList.status) && !journalList.data.length ? (
                  <tr><td colSpan="9" className="journal-empty-cell"><span className="erp-loading-bar erp-loading-bar--inline" aria-hidden="true" /> Loading...</td></tr>
                ) : paginatedJournalList.length ===
                  0 ? (
                  <tr>
                    <td
                      colSpan="9"
                      className="journal-empty-cell"
                    >
                      <strong>
                        No journal voucher records
                        found
                      </strong>

                      <span>
                        {journalListSearch ||
                          journalActiveFilterCount > 0
                          ? "Try changing or clearing the filters."
                          : "Click New Journal Voucher to create an entry."}
                      </span>
                    </td>
                  </tr>
                ) : (
                  paginatedJournalList.map(
                    (journal, index) => {
                      const header =
                        journal.header ||
                        journal ||
                        {};

                      const { totalDr, totalCr } = getJournalTotals(journal);

                      const difference =
                        Math.abs(
                          totalDr - totalCr
                        );

                      const isBalanced =
                        difference < 0.01;

                      return (
                        <tr
                          key={
                            journal.id ||
                            journal._id ||
                            `${header.vNo}-${index}`
                          }
                        >
                          <td className="journal-sr-column">
                            {journalShowingFrom + index}
                          </td>

                          <td className="journal-voucher-number">
                            {header.vNo || "-"}
                          </td>

                          <td>
                            {header.vDate || "-"}
                          </td>

                          <td className="journal-narration">
                            {header.narr ||
                              header.narration ||
                              "-"}
                          </td>

                          <td className="journal-amount-column journal-debit-amount">
                            ₹
                            {totalDr.toLocaleString(
                              "en-IN",
                              {
                                minimumFractionDigits: 2,
                                maximumFractionDigits: 2,
                              }
                            )}
                          </td>

                          <td className="journal-amount-column journal-credit-amount">
                            ₹
                            {totalCr.toLocaleString(
                              "en-IN",
                              {
                                minimumFractionDigits: 2,
                                maximumFractionDigits: 2,
                              }
                            )}
                          </td>

                          <td className="journal-amount-column">
                            ₹
                            {difference.toLocaleString(
                              "en-IN",
                              {
                                minimumFractionDigits: 2,
                                maximumFractionDigits: 2,
                              }
                            )}
                          </td>

                          <td>
                            <span
                              className={`journal-status-badge ${isBalanced
                                ? "balanced"
                                : "unbalanced"
                                }`}
                            >
                              {isBalanced
                                ? "Balanced"
                                : "Unbalanced"}
                            </span>
                          </td>

                          <td className="journal-actions-column">
                            <div className="journal-row-actions">
                              <button
                                type="button"
                                className="journal-action-button view"
                                title="View Journal Voucher"
                                onClick={() => {
                                  setIsFormReadOnly(true);
                                  setTransactionFormMode(
                                    (previous) => ({
                                      ...previous,
                                      ["Journal Voucher"]:
                                        true,
                                    })
                                  );

                                  editJournal(journal);
                                }}
                              >
                                <Eye size={16} />
                              </button>

                              {journalPermission.edit && <button
                                type="button"
                                className="journal-action-button edit"
                                title="Edit Journal Voucher"
                                onClick={() => {
                                  setTransactionFormMode(
                                    (previous) => ({
                                      ...previous,
                                      ["Journal Voucher"]:
                                        true,
                                    })
                                  );

                                  editJournal(journal);
                                }}
                              >
                                <Pencil size={16} />
                              </button>}

                              {journalPermission.delete && <button
                                type="button"
                                className="journal-action-button delete"
                                title="Delete Journal Voucher"
                                onClick={() =>
                                  deleteJournal(
                                    journal.id ||
                                    journal._id
                                  )
                                }
                              >
                                <Trash2 size={16} />
                              </button>}
                            </div>
                          </td>
                        </tr>
                      );
                    }
                  )
                )}
              </tbody>
            </table>
          </div>

          <div className="journal-pagination-footer">
            <div className="journal-pagination-info">
              Showing{" "}
              <strong>
                {journalShowingFrom}
              </strong>{" "}
              to{" "}
              <strong>
                {journalShowingTo}
              </strong>{" "}
              of{" "}
              <strong>
                {journalList.pagination.totalRecords}
              </strong>{" "}
              entries
            </div>

            <div className="journal-pagination-controls">
              <select
                value={journalListRowsPerPage}
                onChange={(event) =>
                  setJournalListRowsPerPage(
                    Number(event.target.value)
                  )
                }
              >
                <option value={10}>10</option>
                <option value={20}>20</option>
                <option value={50}>50</option>
                <option value={100}>100</option>
              </select>

              <div className="journal-page-buttons">
                <button
                  type="button"
                  disabled={journalSafePage === 1}
                  onClick={() =>
                    setJournalListCurrentPage(
                      (previous) =>
                        Math.max(
                          previous - 1,
                          1
                        )
                    )
                  }
                >
                  <ChevronLeft size={16} />
                </button>

                {getJournalPaginationPages().map(
                  (pageNumber) => (
                    <button
                      type="button"
                      key={pageNumber}
                      className={
                        pageNumber ===
                          journalSafePage
                          ? "active"
                          : ""
                      }
                      onClick={() =>
                        setJournalListCurrentPage(
                          pageNumber
                        )
                      }
                    >
                      {pageNumber}
                    </button>
                  )
                )}

                <button
                  type="button"
                  disabled={
                    journalSafePage ===
                    journalTotalPages
                  }
                  onClick={() =>
                    setJournalListCurrentPage(
                      (previous) =>
                        Math.min(
                          previous + 1,
                          journalTotalPages
                        )
                    )
                  }
                >
                  <ChevronRight size={16} />
                </button>
              </div>
            </div>
          </div>
        </div>
      </div>
    );
  };

  // Journal Form
  // =========================================================
  // JOURNAL VOUCHER FORM — RECEIPT STYLE UI
  // =========================================================

  const renderJournalForm = () => (
    <div className="journal-billing-page voucher-design voucher-journal" data-erp-editable-form="journal">
      <div className="journal-billing-card">

        {/* ================= TOP HEADER ================= */}

        <header className="voucher-form-header">
          <div className="voucher-breadcrumb">Transactions <span>/</span> Journal Voucher</div>
          <div className="voucher-title-row"><h2>Journal Voucher</h2><span className="voucher-new-badge">{isFormReadOnly ? "View" : editJournalId ? "Edit" : "New"}</span></div>
          <p>Create balanced debit and credit entries.</p>
        </header>

        {/* ================= JOURNAL INFORMATION ================= */}

        <section className="journal-entry-header-section">
          <div className="journal-section-heading">
            <div className="journal-heading-left">
              <span className="journal-section-dot" />
              <h3>Voucher details</h3>
            </div>

            <div className="journal-header-meta">
              <span>
                Voucher No:
                <strong>{journalFormData.vNo || "-"}</strong>
              </span>

              <span>
                Entries:
                <strong>
                  {journalSummary.totalEntries || 0}
                </strong>
              </span>
            </div>
          </div>

          {/* COMPLETE HEADER IN ONLY TWO ROWS */}

          <div className="journal-header-two-rows">

            {/* ================= FIRST ROW ================= */}

            <div className="journal-field">
              <label>
                Voucher Date <span>*</span>
              </label>

              <input
                type="date"
                name="vDate"
                value={journalFormData.vDate || ""}
                onChange={handleJournalInput}
              />
            </div>

            <div className="journal-field">
              <label>
                Voucher No <span>*</span>
              </label>

              <input
                type="text"
                inputMode="numeric"
                name="vNo"
                value={
                  journalFormData.vNo || ""
                }
                readOnly={
                  autoVoucherNo === true
                }
                placeholder={
                  autoVoucherNo === true
                    ? "Auto generated"
                    : "Enter voucher no"
                }
                onChange={(event) => {
                  if (autoVoucherNo === true) {
                    return;
                  }

                  setJournalFormData(
                    (previous) => ({
                      ...previous,
                      vNo: cleanVoucherNumber(
                        event.target.value
                      ),
                    })
                  );
                }}
              />
            </div>

            <div className="journal-field">
              <label>GST applicable</label>

              <select
                name="isGst"
                value={journalFormData.isGst || "N"}
                onChange={handleJournalInput}
              >
                <option value="N">No</option>
                <option value="Y">Yes</option>
              </select>
            </div>


          </div>
        </section>

        {/* ================= JOURNAL ENTRY GRID ================= */}

        <section className="journal-grid-section">
          <div className="journal-grid-heading">
            <div className="journal-heading-left">
              <span className="journal-section-dot" />
              <h3>Journal entries <small className="voucher-entry-count">{journalSummary.totalEntries || 0} entries</small></h3>
            </div>

            <button
              type="button"
              className="journal-add-row-top-btn"
              onClick={addJournalRow}
            >
              + Add Row
            </button>
          </div>

          <div className="journal-grid-scroll">
            <table className="journal-entry-grid">
              <thead>
                <tr>
                  <th>#</th>
                  <th>Account Code</th>
                  <th>Account Name</th>
                  <th>Debit (₹)</th>
                  <th>Credit (₹)</th>
                </tr>
              </thead>

              <tbody>
                {journalItems.map((item, index) => (
                  <tr key={item.id || index}>
                    <td className="journal-seq-cell">
                      {index + 1}
                    </td>

                    <td>
                      <input
                        type="text"
                        value={item.accountCode || ""}
                        readOnly
                        className="journal-readonly-input"
                      />
                    </td>

                    <td className="journal-account-search-cell">
                      <div className="journal-account-search-wrap">
                        <input
                          type="text"
                          value={item.accountName || ""}
                          onChange={(event) =>
                            handleAccountSearch(
                              index,
                              event.target.value
                            )
                          }
                          onFocus={closeJournalAccounts}
                          onBlur={() => window.setTimeout(() => setActiveAccountRow((row) => (row === index ? null : row)), 150)}
                          onKeyDown={(event) => {
                            if (event.key === "Escape" && activeAccountRow === index) {
                              event.preventDefault();
                              event.stopPropagation();
                              closeJournalAccounts();
                            }
                            if (event.key === "Enter" && activeAccountRow === index && accountSuggestions.length) {
                              event.preventDefault();
                              event.stopPropagation();
                              selectAccount(index, accountSuggestions[0]);
                            }
                          }}
                          placeholder="Type code or account name"
                          autoComplete="off"
                        />

                        {activeAccountRow === index && accountSuggestions.length === 0 && (
                          <div className="journal-account-dropdown journal-account-message" role="status">
                            {journalAccounts.status === "error" ? <>{journalAccounts.error} <button type="button" onMouseDown={(event) => { event.preventDefault(); loadJournalAccounts(); }}>Try again</button></>
                              : journalAccounts.status !== "ready" ? "Loading accounts..." : "No account has this code or name."}
                          </div>
                        )}
                        {activeAccountRow === index &&
                          accountSuggestions.length > 0 && (
                            <div className="journal-account-dropdown">
                              {accountSuggestions.map(
                                (account, accountIndex) => (
                                  <button
                                    type="button"
                                    key={
                                      account._id ||
                                      account.id ||
                                      getAccountCode(account) ||
                                      accountIndex
                                    }
                                    className="journal-account-option"
                                    onMouseDown={(event) => {
                                      event.preventDefault();
                                      event.stopPropagation();

                                      selectAccount(
                                        index,
                                        account
                                      );
                                    }}
                                  >
                                    <span className="journal-option-code">
                                      {getAccountCode(account) || "-"}
                                    </span>

                                    <span className="journal-option-name">
                                      {getAccountName(account) || "-"}
                                    </span>
                                  </button>
                                )
                              )}
                            </div>
                          )}
                      </div>
                    </td>

                    <td>
                      <input
                        type="number"
                        min="0"
                        step="0.01"
                        value={item.drAmount}
                        onChange={(event) =>
                          updateJournalItem(
                            index,
                            "drAmount",
                            event.target.value
                          )
                        }
                        className="journal-amount-input"
                      />
                    </td>

                    <td>
                      <input
                        type="number"
                        min="0"
                        step="0.01"
                        value={item.crAmount}
                        onChange={(event) =>
                          updateJournalItem(
                            index,
                            "crAmount",
                            event.target.value
                          )
                        }
                        className="journal-amount-input"
                      />
                    </td>
                  </tr>
                ))}
              </tbody>
              <tfoot><tr><td colSpan="3">Total</td>
                <td>{Number(journalSummary.totalDr || 0).toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</td>
                <td>{Number(journalSummary.totalCr || 0).toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</td>
              </tr></tfoot>
            </table>
          </div>

          {/* ================= GRID FOOTER ================= */}

          <div className="journal-grid-footer">
            <button
              type="button"
              className="journal-add-row-bottom-btn"
              onClick={addJournalRow}
            >
              + Add Row
            </button>

            <div className="journal-grid-footer-info">
              <span>
                Total Entries:
                <strong>
                  {journalSummary.totalEntries || 0}
                </strong>
              </span>
            </div>
          </div>
        </section>

        {/* ================= JOURNAL SUMMARY ================= */}

        <div className="voucher-journal-bottom">
            <div className="journal-field journal-narration-inline">
              <label>Narration</label>

              <input
                type="text"
                name="narr"
                value={journalFormData.narr || ""}
                onChange={handleJournalInput}
                placeholder="Enter narration"
              />
            </div>
        <section className="journal-summary-section">
          <div className="journal-summary-heading">
            <div className="journal-heading-left">
              <span className="journal-section-dot" />
              <h3>Journal Summary</h3>
            </div>

            <span
              className={`journal-balance-status ${Number(journalSummary.difference || 0) === 0
                ? "balanced"
                : "unbalanced"
                }`}
            >
              {Number(journalSummary.difference || 0) === 0
                ? "Balanced"
                : "Difference Found"}
            </span>
          </div>

          <div className="journal-summary-grid">
            <div className="journal-summary-card">
              <span>Total Debit</span>

              <strong>
                ₹
                {Number(
                  journalSummary.totalDr || 0
                ).toLocaleString("en-IN", {
                  minimumFractionDigits: 2,
                  maximumFractionDigits: 2
                })}
              </strong>
            </div>

            <div className="journal-summary-card">
              <span>Total Credit</span>

              <strong>
                ₹
                {Number(
                  journalSummary.totalCr || 0
                ).toLocaleString("en-IN", {
                  minimumFractionDigits: 2,
                  maximumFractionDigits: 2
                })}
              </strong>
            </div>

            <div
              className={`journal-summary-card difference ${Number(journalSummary.difference || 0) === 0
                ? "balanced"
                : "unbalanced"
                }`}
            >
              <span>Difference</span>

              <strong>
                ₹
                {Number(
                  journalSummary.difference || 0
                ).toLocaleString("en-IN", {
                  minimumFractionDigits: 2,
                  maximumFractionDigits: 2
                })}
              </strong>
            </div>

            <div className="journal-summary-card">
              <span>Total Entries</span>

              <strong>
                {journalSummary.totalEntries || 0}
              </strong>
            </div>
          </div>
        </section>
        </div>
        <footer className="voucher-form-footer">
          <small>Required fields marked <span>*</span></small>
          <div className="voucher-footer-actions">
            <button
              type="button"
              className="voucher-primary-button"
              onClick={() => runTransactionSave(saveJournalVoucher)}
              disabled={transactionSaveBusy}
            >
              <Save size={14} /> {editJournalId ? "Update" : "Save"}
            </button>
            <button
              type="button"
              className="voucher-secondary-button erp-form-cancel-button"
              onClick={() => requestTransactionFormExit(() => {
                resetJournalForm();
                openTransactionList("Journal Voucher");
              })}
              aria-label="Cancel Journal Voucher"
            >
              <X size={14} /> Cancel
            </button>
          </div>
        </footer>
      </div>
    </div>
  );
  /* =========================================================
   PAYMENT LIST FILTERING AND PAGINATION
   ========================================================= */

  const paymentList = useVoucherList({
    path: "/transaction/payment/list", open: activeTransaction === "Payment" && !transactionFormMode?.["Payment"],
    page: paymentListCurrentPage, limit: paymentListRowsPerPage, search: paymentListSearch, filters: paymentAppliedFilters,
  });
  const paginatedPaymentList = paymentList.data;

  const paymentActiveFilterCount = [
    paymentAppliedFilters.fromDate,
    paymentAppliedFilters.toDate,
    paymentAppliedFilters.party,
    paymentAppliedFilters.paymentType,
  ].filter((value) =>
    String(value || "").trim()
  ).length;

  const paymentTotalPages = paymentList.pagination.totalPages;
  const paymentSafePage = paymentList.pagination.currentPage;
  const paymentShowingFrom = paymentList.pagination.startRecord;
  const paymentShowingTo = paymentList.pagination.endRecord;

  const getPaymentPaginationPages = () => {
    const pages = [];

    const startPage = Math.max(
      1,
      paymentSafePage - 2
    );

    const endPage = Math.min(
      paymentTotalPages,
      paymentSafePage + 2
    );

    for (
      let pageNumber = startPage;
      pageNumber <= endPage;
      pageNumber += 1
    ) {
      pages.push(pageNumber);
    }

    return pages;
  };

  useEffect(() => {
    setPaymentListCurrentPage(1);
  }, [
    paymentListSearch,
    paymentListRowsPerPage,
  ]);

  const exportPaymentList = async (write) => {
    setExportingList(true);
    try {
      const payments = await readAllVouchers("/transaction/payment/list", { ...paymentAppliedFilters, search: paymentListSearch });
      if (!payments.length) return alert("There are no payments to export for the current filters.");
      await write(payments, businessDateIST(), localStorage.getItem("firmName") || "");
    } catch (error) {
      console.error("Payment export error:", error);
      alertFailed("The payment list could not be exported. Please try again.");
    } finally {
      setExportingList(false);
    }
  };

  // Payment List
  const renderPaymentList = () => {
    const { today: todayPaymentCount = 0, debit: totalDebitAmount = 0, credit: totalCreditAmount = 0, cash: cashPaymentCount = 0, count: paymentCount = 0 } = paymentList.summary;

    return (
      <div className="erp-transaction-list-page receipt-premium-list-page payment-list-page">
        <div className="receipt-premium-heading">
          <div className="receipt-premium-title">
            <h2>Payment List</h2>
            <p>
              Manage supplier and account payments
            </p>
          </div>

          <div className="receipt-premium-heading-actions">
            {paymentPermission.add && <button
              type="button"
              className="receipt-premium-button receipt-premium-add-button"
              onClick={() => openTransactionEntry("Payment")}
            >
              <Plus size={14} />
              New Payment
            </button>}

            {paymentPermission.export && <button
              type="button"
              className="receipt-premium-button receipt-premium-excel-button"
              disabled={exportingList}
              onClick={() => exportPaymentList(exportPaymentsToExcel)}
            >
              <FileSpreadsheet size={14} />
              Export Excel
            </button>}

            {paymentPermission.export && <button
              type="button"
              className="receipt-premium-button receipt-premium-pdf-button"
              disabled={exportingList}
              onClick={() => exportPaymentList(exportPaymentsToPdf)}
            >
              <FileText size={14} />
              Export PDF
            </button>}

            <button
              type="button"
              className="receipt-premium-button receipt-premium-print-button"
              onClick={() => window.print()}
            >
              <Printer size={14} />
              Print List
            </button>
          </div>
        </div>

        <div className="receipt-premium-summary-grid">
          <div className="receipt-premium-summary-card">
            <div className="receipt-premium-summary-icon blue">
              <CalendarDays size={20} />
            </div>

            <div className="receipt-premium-summary-content">
              <span>Today's Payments</span>
              <strong>{todayPaymentCount}</strong>
              <small>
                {new Date().toLocaleDateString(
                  "en-GB"
                )}
              </small>
            </div>
          </div>

          <div className="receipt-premium-summary-card">
            <div className="receipt-premium-summary-icon violet">
              <ReceiptText size={20} />
            </div>

            <div className="receipt-premium-summary-content">
              <span>Total Payments</span>
              <strong>
                {paymentCount}
              </strong>
              <small>Filtered records</small>
            </div>
          </div>

          <div className="receipt-premium-summary-card">
            <div className="receipt-premium-summary-icon red">
              <Wallet size={20} />
            </div>

            <div className="receipt-premium-summary-content">
              <span>Total Debit</span>
              <strong>
                ₹
                {totalDebitAmount.toLocaleString(
                  "en-IN",
                  {
                    minimumFractionDigits: 2,
                    maximumFractionDigits: 2,
                  }
                )}
              </strong>
              <small>Filtered records</small>
            </div>
          </div>

          <div className="receipt-premium-summary-card">
            <div className="receipt-premium-summary-icon green">
              <Wallet size={20} />
            </div>

            <div className="receipt-premium-summary-content">
              <span>Total Credit</span>
              <strong>
                ₹
                {totalCreditAmount.toLocaleString(
                  "en-IN",
                  {
                    minimumFractionDigits: 2,
                    maximumFractionDigits: 2,
                  }
                )}
              </strong>
              <small>Filtered records</small>
            </div>
          </div>

          <div className="receipt-premium-summary-card">
            <div className="receipt-premium-summary-icon orange">
              <ReceiptText size={20} />
            </div>

            <div className="receipt-premium-summary-content">
              <span>Cash Payments</span>
              <strong>{cashPaymentCount}</strong>
              <small>Filtered records</small>
            </div>
          </div>
        </div>

        <div className="receipt-premium-toolbar">
          <div className="receipt-premium-search-box">
            <Search size={15} />

            <input
              type="text"
              value={paymentListSearch}
              placeholder="Search voucher, party, cheque or bank..."
              onChange={(event) =>
                setPaymentListSearch(
                  event.target.value
                )
              }
            />

            {paymentListSearch && (
              <button
                type="button"
                className="receipt-premium-clear-search"
                onClick={() =>
                  setPaymentListSearch("")
                }
              >
                ×
              </button>
            )}
          </div>

          <button
            type="button"
            className={`receipt-premium-filter-button ${paymentFiltersVisible
              ? "active"
              : paymentActiveFilterCount > 0
                ? "has-active-filters"
                : ""
              }`}
            aria-expanded={paymentFiltersVisible}
            onClick={() =>
              setPaymentFiltersVisible(
                (previous) => !previous
              )
            }
          >
            <SlidersHorizontal size={15} />
            Apply Filter

            {paymentActiveFilterCount > 0 && (
              <span className="receipt-filter-count">
                {paymentActiveFilterCount}
              </span>
            )}

            <ChevronDown
              size={15}
              className={
                paymentFiltersVisible
                  ? "receipt-filter-chevron open"
                  : "receipt-filter-chevron"
              }
            />
          </button>
        </div>

        {paymentFiltersVisible && (
          <div className="receipt-premium-filter-panel">
            <div className="receipt-filter-field">
              <label>From Date</label>

              <input
                type="date"
                value={
                  paymentDraftFilters.fromDate
                }
                onChange={(event) =>
                  handlePaymentDraftFilterChange(
                    "fromDate",
                    event.target.value
                  )
                }
              />
            </div>

            <div className="receipt-filter-field">
              <label>To Date</label>

              <input
                type="date"
                value={
                  paymentDraftFilters.toDate
                }
                onChange={(event) =>
                  handlePaymentDraftFilterChange(
                    "toDate",
                    event.target.value
                  )
                }
              />
            </div>

            <div className="receipt-filter-field">
              <label>Party Name</label>

              <input
                type="text"
                value={
                  paymentDraftFilters.party
                }
                placeholder="Enter party name"
                onChange={(event) =>
                  handlePaymentDraftFilterChange(
                    "party",
                    event.target.value
                  )
                }
              />
            </div>

            <div className="receipt-filter-field">
              <label>Payment Type</label>

              <select
                value={
                  paymentDraftFilters.paymentType
                }
                onChange={(event) =>
                  handlePaymentDraftFilterChange(
                    "paymentType",
                    event.target.value
                  )
                }
              >
                <option value="">
                  All Types
                </option>
                <option value="Cash">Cash</option>
                <option value="Bank">Bank</option>
                <option value="Cheque">
                  Cheque
                </option>
              </select>
            </div>

            <div className="receipt-filter-actions">
              <button
                type="button"
                className="receipt-filter-clear-button"
                onClick={clearPaymentListFilters}
              >
                Clear
              </button>

              <button
                type="button"
                className="receipt-filter-apply-button"
                onClick={applyPaymentListFilters}
              >
                <SlidersHorizontal size={15} />
                Apply Filter
              </button>
            </div>
          </div>
        )}

        <div className="receipt-premium-table-card">
          <div className="receipt-premium-table-scroll">
            <table className="receipt-premium-table">
              <thead>
                <tr>
                  <th className="receipt-premium-sr-column">
                    SrNo
                  </th>
                  <th>Voucher No</th>
                  <th>Date</th>
                  <th>Party Name</th>
                  <th>Payment Type</th>
                  <th>Cheque No</th>
                  <th>Cheque Date</th>
                  <th className="receipt-premium-amount-column">
                    Debit Amount
                  </th>
                  <th className="receipt-premium-amount-column">
                    Credit Amount
                  </th>
                  <th>Narration</th>
                  <th className="receipt-premium-actions-column">
                    Actions
                  </th>
                </tr>
              </thead>

              <tbody>
                {paymentList.status === "error" ? (
                  <tr><td colSpan="11" className="receipt-premium-empty-row"><strong>{paymentList.error}</strong><button type="button" className="list-retry-button" onClick={paymentList.reload}>Try again</button></td></tr>
                ) : ["idle", "loading"].includes(paymentList.status) && !paymentList.data.length ? (
                  <tr><td colSpan="11" className="receipt-premium-empty-row"><span className="erp-loading-bar erp-loading-bar--inline" aria-hidden="true" /> Loading...</td></tr>
                ) : paginatedPaymentList.length ===
                  0 ? (
                  <tr>
                    <td
                      colSpan="11"
                      className="receipt-premium-empty-row"
                    >
                      <strong>
                        No payment records found
                      </strong>

                      <span>
                        {paymentListSearch ||
                          paymentActiveFilterCount > 0
                          ? "Try changing or clearing the filters."
                          : "Click New Payment to create a payment."}
                      </span>
                    </td>
                  </tr>
                ) : (
                  paginatedPaymentList.map(
                    (payment, index) => {
                      const header =
                        payment.header ||
                        payment ||
                        {};

                      return (
                        <tr
                          key={
                            payment.id ||
                            header._id ||
                            `${header.vNo}-${index}`
                          }
                        >
                          <td>
                            {paymentShowingFrom + index}
                          </td>

                          <td>
                            {paymentVoucherLabel(header) || "-"}
                          </td>

                          <td>
                            {header.vDate || "-"}
                          </td>

                          <td>
                            {header.partyName ||
                              "-"}
                          </td>

                          <td>
                            {header.bankCashName || header.bankCash ||
                              "-"}
                          </td>

                          <td>
                            {header.chqNo ||
                              header.chequeNo ||
                              "-"}
                          </td>

                          <td>
                            {header.chqDate ||
                              header.chequeDate ||
                              "-"}
                          </td>

                          <td className="amount-cell">
                            ₹
                            {Number(
                              header.settlementAmount ?? header.drAmt ?? header.amount ?? 0
                            ).toLocaleString(
                              "en-IN",
                              {
                                minimumFractionDigits: 2,
                                maximumFractionDigits: 2,
                              }
                            )}
                          </td>

                          <td className="amount-cell">
                            ₹
                            {Number(
                              header.crAmt ?? header.amount ?? 0
                            ).toLocaleString(
                              "en-IN",
                              {
                                minimumFractionDigits: 2,
                                maximumFractionDigits: 2,
                              }
                            )}
                          </td>

                          <td>
                            {header.narr ||
                              header.narration ||
                              "-"}
                          </td>

                          <td>
                            <div className="receipt-premium-actions">
                              {paymentPermission.view && <button
                                type="button"
                                className="receipt-premium-action-button view"
                                title="View Payment"
                                onClick={() => {
                                  setIsFormReadOnly(true);
                                  setTransactionFormMode(
                                    (previous) => ({
                                      ...previous,
                                      Payment: true,
                                    })
                                  );

                                  editPayment(payment, { readOnly: true });
                                }}
                              >
                                <Eye size={14} />
                              </button>}

                              {paymentPermission.edit && <button
                                type="button"
                                className="receipt-premium-action-button edit"
                                title="Edit Payment"
                                onClick={() => {
                                  setTransactionFormMode(
                                    (previous) => ({
                                      ...previous,
                                      Payment: true,
                                    })
                                  );

                                  editPayment(payment);
                                }}
                              >
                                <Pencil size={14} />
                              </button>}

                              {paymentPermission.delete && <button
                                type="button"
                                className="receipt-premium-action-button delete"
                                title="Delete Payment"
                                onClick={() =>
                                  deletePayment(
                                    payment
                                  )
                                }
                              >
                                <Trash2 size={14} />
                              </button>}
                            </div>
                          </td>
                        </tr>
                      );
                    }
                  )
                )}
              </tbody>
            </table>
          </div>

          <div className="receipt-premium-pagination-footer">
            <div className="receipt-premium-pagination-info">
              Showing{" "}
              <strong>
                {paymentShowingFrom}
              </strong>{" "}
              to{" "}
              <strong>
                {paymentShowingTo}
              </strong>{" "}
              of{" "}
              <strong>
                {paymentList.pagination.totalRecords}
              </strong>{" "}
              entries
            </div>

            <div className="receipt-premium-pagination-controls">
              <select
                value={paymentListRowsPerPage}
                onChange={(event) =>
                  setPaymentListRowsPerPage(
                    Number(event.target.value)
                  )
                }
              >
                <option value={10}>10</option>
                <option value={20}>20</option>
                <option value={50}>50</option>
                <option value={100}>100</option>
              </select>

              <button
                type="button"
                disabled={paymentSafePage === 1}
                onClick={() =>
                  setPaymentListCurrentPage(
                    (previous) =>
                      Math.max(
                        previous - 1,
                        1
                      )
                  )
                }
              >
                <ChevronLeft size={15} />
              </button>

              {getPaymentPaginationPages().map(
                (pageNumber) => (
                  <button
                    type="button"
                    key={pageNumber}
                    className={
                      pageNumber ===
                        paymentSafePage
                        ? "active"
                        : ""
                    }
                    onClick={() =>
                      setPaymentListCurrentPage(
                        pageNumber
                      )
                    }
                  >
                    {pageNumber}
                  </button>
                )
              )}

              <button
                type="button"
                disabled={
                  paymentSafePage ===
                  paymentTotalPages
                }
                onClick={() =>
                  setPaymentListCurrentPage(
                    (previous) =>
                      Math.min(
                        previous + 1,
                        paymentTotalPages
                      )
                  )
                }
              >
                <ChevronRight size={15} />
              </button>
            </div>
          </div>
        </div>
      </div>
    );
  };

  // Payment Form
  const renderPaymentForm = () => (
    <div className="receipt-billing-page payment-entry-page" data-erp-editable-form="payment">
      {/* Uses the Receipt entry classes so both forms share one design. */}
      <div className="receipt-billing-topbar">
        <div className="receipt-billing-title-wrap">
          <h2>Payment Entry</h2>
          <span className="receipt-billing-badge">
            {isFormReadOnly ? "View Payment" : editPaymentId ? "Edit Payment" : "New Payment"}
          </span>
        </div>

        <div className="receipt-billing-header-actions">
          <button
            type="button"
            className="receipt-save-main-btn"
            onClick={() => runTransactionSave(savePayment)}
            disabled={transactionSaveBusy}
          >
            <Save size={14} /> {editPaymentId ? "Update" : "Save"}
          </button>

          <button
            type="button"
            className="erp-form-cancel-button"
            disabled={transactionSaveBusy}
            onClick={() => requestTransactionFormExit(() => {
              resetPaymentForm();
              openTransactionList("Payment");
            })}
          >
            <X size={14} /> Cancel
          </button>
        </div>
      </div>

      <section className="receipt-billing-section receipt-header-section">
        <div className="receipt-section-heading">
          <span className="receipt-section-dot" />
          <h3>Payment Information</h3>

          <div className="receipt-header-status">
            <span>
              Voucher No:
              <strong>{paymentVoucherLabel(paymentFormData) || "-"}</strong>
            </span>
            <span>
              Mode:
              <strong>{paymentFormData.bankCashName || "-"}</strong>
            </span>
          </div>
        </div>

        <div className="payment-entry-rows">
          <div className="payment-entry-row">
            <div className="payment-entry-group payment-group-voucher">
            <div className="receipt-field">
              <label>Voucher Date <span>*</span></label>
              <input type="date" name="vDate" value={paymentFormData.vDate} onChange={handlePaymentInput} />
            </div>

            <div className="receipt-field">
              <label>Voucher Series</label>
              <input
                type="text"
                name="vSeries"
                list="payment-series-options"
                maxLength={10}
                autoComplete="off"
                placeholder="Optional"
                aria-label="Voucher Series"
                value={paymentFormData.vSeries}
                readOnly={Boolean(editPaymentId)}
                onChange={(event) => {
                  const vSeries = event.target.value.toUpperCase();
                  setPaymentFormData((previous) => ({ ...previous, vSeries }));
                }}
              />
              <datalist id="payment-series-options">
                {paymentSeriesOptions.map((series) => <option key={series} value={series} />)}
              </datalist>
            </div>

            <div className="receipt-field">
              <label>Voucher Number</label>
              <input
                type="text"
                inputMode="numeric"
                name="vNo"
                value={paymentFormData.vNo || ""}
                readOnly={autoVoucherNo === true}
                placeholder={autoVoucherNo === true ? "Auto generated" : "Enter payment number"}
                onChange={(event) => {
                  if (autoVoucherNo === true) return;
                  setPaymentFormData((previous) => ({ ...previous, vNo: cleanVoucherNumber(event.target.value) }));
                }}
              />
            </div>
            </div>

            <div className="payment-entry-group payment-group-account">
            <div className="receipt-field receipt-party-field party-search-box">
              <label>Cash/Bank Account <span>*</span></label>
              <PaymentAccountSelect
                purpose="source"
                name="bankCash"
                label="Cash/Bank Account"
                placeholder="Search cash/bank"
                code={paymentFormData.bankCash}
                accountName={paymentFormData.bankCashName}
                onSelect={(account) => setPaymentFormData((previous) => ({
                  ...previous, bankCash: account?.accountCode || "", bankCashName: account?.accountName || "",
                }))}
              />
            </div>

            <div className="receipt-field receipt-party-field party-search-box">
              <label>Party/Account Name <span>*</span></label>
              <PaymentAccountSelect
                purpose="beneficiary"
                name="partyName"
                label="Party/Account Name"
                placeholder="Search supplier, expense or payable"
                code={paymentFormData.partyCode}
                accountName={paymentFormData.partyName}
                onSelect={selectPaymentParty}
              />
            </div>

            {/* The cash or bank amount actually paid. */}
            <div className="receipt-field">
              <label>Amount <span>*</span></label>
              <input
                type="number"
                min="0"
                step="0.01"
                name="amount"
                value={paymentFormData.amount}
                placeholder="0.00"
                className="receipt-number-input"
                onChange={handlePaymentInput}
              />
            </div>
            </div>
          </div>

          <div className="payment-entry-row">
            {paymentFormData.adjustments.map((adjustment, index) => (
              <div className="payment-entry-group payment-group-adjustment" key={index}>
                <div className="receipt-field receipt-party-field party-search-box">
                  <label>Adjustment Account {index + 1}</label>
                  <PaymentAccountSelect
                    purpose="adjustment"
                    name={`adjustedAc${index + 1}`}
                    label={`Adjustment Account ${index + 1}`}
                    placeholder="Optional"
                    code={adjustment.accountCode}
                    accountName={adjustment.accountName}
                    onSelect={(account) => updatePaymentAdjustment(index, {
                      accountCode: account?.accountCode || "", accountName: account?.accountName || "",
                    })}
                  />
                </div>
                <div className="receipt-field">
                  <label>Account {index + 1} Amount</label>
                  <input
                    type="number"
                    min="0"
                    step="0.01"
                    name={`adjustedAmt${index + 1}`}
                    value={adjustment.amount}
                    placeholder="0.00"
                    aria-label={`Account ${index + 1} Amount`}
                    className="receipt-number-input"
                    onChange={(event) => updatePaymentAdjustment(index, { amount: event.target.value })}
                  />
                </div>
                <div className="receipt-field">
                  <label>Dr/Cr</label>
                  <select
                    name={`drCr${index + 1}`}
                    value={adjustment.drCr}
                    aria-label={`Account ${index + 1} Dr/Cr`}
                    title="Cr adds to the amount settled (discount received). Dr is taken from it (bank charges)."
                    onChange={(event) => updatePaymentAdjustment(index, { drCr: event.target.value })}
                  >
                    <option>Dr</option>
                    <option>Cr</option>
                  </select>
                </div>
              </div>
            ))}
          </div>

          <div className="payment-entry-row">
            <div className="payment-entry-group payment-group-cheque">
            <div className="receipt-field">
              <label>Cheque Number</label>
              <input type="text" name="chqNo" value={paymentFormData.chqNo} onChange={handlePaymentInput} />
            </div>
            <div className="receipt-field">
              <label>Cheque Date</label>
              <input type="date" name="chqDate" value={paymentFormData.chqDate} onChange={handlePaymentInput} />
            </div>
            <div className="receipt-field">
              <label>Clearing Date</label>
              <input type="date" name="clearingDate" value={paymentFormData.clearingDate} onChange={handlePaymentInput} />
            </div>
            </div>
            <div className="payment-entry-group">
            <div className="receipt-field">
              <label>Narration</label>
              <input type="text" name="narr" value={paymentFormData.narr} placeholder="Enter narration" onChange={handlePaymentInput} />
            </div>
            </div>
          </div>

          <div className="payment-entry-row">
            <div className="payment-entry-group payment-group-rtgs">
            <div className="receipt-field">
              <label>Party Bank (RTGS)</label>
              <input type="text" name="partyBankName" value={paymentFormData.partyBankName} onChange={handlePaymentInput} />
            </div>
            <div className="receipt-field">
              <label>Bank A/c No (RTGS)</label>
              <input type="text" name="bankAccountNo" value={paymentFormData.bankAccountNo} onChange={handlePaymentInput} />
            </div>
            </div>
          </div>
        </div>
      </section>

      {paymentBillsApply && <section className="receipt-billing-section receipt-grid-section">
        <div className="receipt-grid-toolbar">
          <div className="receipt-grid-title">
            <span className="receipt-section-dot" />
            <h3>Bill Wise Adjustment</h3>
          </div>

          <div className="receipt-grid-toolbar-right">
            <span>
              Total Bills:
              <strong>{paymentItems.length}</strong>
            </span>
            <span>
              Settlement Amount:
              <strong>₹{paymentSettlement.toFixed(2)}</strong>
            </span>
          </div>
        </div>

        <div className="receipt-bill-table-scroll">
          <table className="receipt-bill-table payment-bill-table">
            <thead>
              <tr>
                <th className="receipt-col-sr">#</th>
                <th>Trn</th>
                <th>Trn Series</th>
                <th>Voucher No</th>
                <th className="receipt-align-right">Bill Amount</th>
                <th className="receipt-align-right">Previous Adjust</th>
                <th className="receipt-align-right">Balance Amount</th>
                <th className="receipt-align-right">Now Adjust</th>
              </tr>
            </thead>
            <tbody>
              {paymentItems.map((item, index) => (
                <tr key={item.id}>
                  <td className="receipt-col-sr">{index + 1}</td>
                  <td>{item.trn}</td>
                  <td>{item.trnSeries || "-"}</td>
                  <td>{item.voucherNo}</td>
                  <td className="receipt-align-right">₹{Number(item.amount || 0).toFixed(2)}</td>
                  <td className="receipt-align-right">₹{Number(item.previouslyAdjusted || 0).toFixed(2)}</td>
                  <td className="receipt-align-right receipt-balance-value">₹{paymentItemBalance(item).toFixed(2)}</td>
                  <td><input className="receipt-table-number-input" inputMode="decimal" value={item.newAdjusted} placeholder="0.00" aria-label={`Now Adjust ${index + 1}`} onChange={(e) => updatePaymentAllocation(index, e.target.value)} /></td>
                </tr>
              ))}
              {(paymentItems.length === 0 || paymentBills.status === "error") && (
                <tr>
                  <td colSpan="8" className="receipt-empty-row" role={paymentBills.status === "error" ? "alert" : "status"}>
                    {paymentBills.status === "loading" ? "Loading pending bills..."
                      : paymentBills.status === "error" ? <>{paymentBills.message} <button type="button" className="payment-add-row-button" onClick={() => loadPaymentBills(paymentFormData.partyCode, editPaymentId ? paymentItems : null)}>Retry</button></>
                      : paymentFormData.partyCode ? "No pending bills for this account. The payment will be saved on account."
                      : "Select a Party/Account to load its pending bills."}
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>

        <div className="receipt-grid-footer">
          <div className="receipt-grid-footer-left">
            <span>
              Total Items:
              <strong>{paymentItems.length}</strong>
            </span>
          </div>

          <div className="receipt-grid-footer-right">
            <span>
              Adjusted:
              <strong>₹{paymentAdjusted.toFixed(2)}</strong>
            </span>
            <span>
              Balance:
              <strong>₹{paymentBillBalance.toFixed(2)}</strong>
            </span>
          </div>
        </div>
      </section>}

      <section className="receipt-invoice-summary">
        <div className="receipt-invoice-summary-header">
          <div className="receipt-invoice-summary-title">
            <span className="receipt-invoice-summary-dot" />
            <h3>Payment Summary</h3>
          </div>

          <div className="receipt-invoice-summary-right">
            <span>
              Party:
              <strong>{paymentFormData.partyName || "Not selected"}</strong>
            </span>
          </div>
        </div>

        <div className="receipt-invoice-summary-cards">
          <div className="receipt-invoice-summary-card">
            <span>Payment Amount</span>
            <strong>₹{Number(paymentFormData.amount || 0).toFixed(2)}</strong>
          </div>
          <div className="receipt-invoice-summary-card">
            <span>Settlement Amount</span>
            <strong>₹{paymentSettlement.toFixed(2)}</strong>
          </div>
          <div className="receipt-invoice-summary-card">
            <span>Total Adjusted</span>
            <strong>₹{paymentAdjusted.toFixed(2)}</strong>
          </div>
          <div className="receipt-invoice-summary-card">
            <span>Unadjusted Amount</span>
            <strong>₹{roundPaymentAmount(paymentSettlement - paymentAdjusted).toFixed(2)}</strong>
          </div>
          <div className="receipt-invoice-summary-card receipt-invoice-summary-orange">
            <span>Bill Balance</span>
            <strong>₹{paymentBillBalance.toFixed(2)}</strong>
          </div>
        </div>
      </section>
    </div>
  );

  // Cheque Bounce List
  // Cheque Bounce List
  const renderChequeBounceList = () => {
    const today = businessDateIST();
    const activeBounceRows = chequeBounceListRows.filter((row) => voucherStatus(row) !== "Cancelled");

    const todayChequeBounces =
      activeBounceRows.filter(
        (chequeBounce) =>
          String(
            chequeBounce.chqBounceDate || ""
          )
            .slice(0, 10) === today
      );

    const totalChequeAmount =
      activeBounceRows.reduce(
        (total, chequeBounce) =>
          total +
          Number(
            chequeBounce.chequeAmt || 0
          ),
        0
      );

    const totalBounceCharges =
      activeBounceRows.reduce(
        (total, chequeBounce) =>
          total +
          Number(
            chequeBounce.chqBounceCharges || 0
          ),
        0
      );

    const totalBounceAmount =
      activeBounceRows.reduce(
        (total, chequeBounce) =>
          total +
          Number(
            chequeBounce.totalAmt ||
            (Number(
              chequeBounce.chequeAmt
            ) || 0) +
            (Number(
              chequeBounce.chqBounceCharges
            ) || 0)
          ),
        0
      );

    return (
      <div className="erp-transaction-list-page cheque-bounce-premium-list-page">
        {/* PAGE HEADER */}

        <div className="cheque-bounce-premium-heading">
          <div className="cheque-bounce-premium-title">
            <h2>Cheque Bounce List</h2>

            <p>
              Manage all cheque bounce transactions
            </p>
          </div>

          <div className="cheque-bounce-heading-actions">
            {chequeBouncePermission.add && (
            <button
              type="button"
              className="cheque-bounce-main-button cheque-bounce-add-button"
              onClick={() => {
                resetChequeBounceForm();

                setTransactionFormMode(
                  (previous) => ({
                    ...previous,
                    ["Cheque Bounce"]: true,
                  })
                );
              }}
            >
              <Plus size={15} />
              New Cheque Bounce
            </button>
            )}
            {chequeBouncePermission.export && exportButtons("ChequeBounce", "/transaction/cheque-bounce/list", { search: chequeBounceListSearchDebounced, ...chequeBounceAppliedFilters },
              "cheque-bounce-main-button cheque-bounce-excel-button", "cheque-bounce-main-button cheque-bounce-pdf-button")}

            <button
              type="button"
              className="cheque-bounce-main-button cheque-bounce-print-button"
              onClick={() => window.print()}
            >
              <Printer size={15} />
              Print List
            </button>
          </div>
        </div>

        {/* SUMMARY CARDS */}

        <div className="cheque-bounce-summary-grid">
          <div className="cheque-bounce-summary-card">
            <div className="cheque-bounce-summary-icon blue">
              <CalendarDays size={19} />
            </div>

            <div className="cheque-bounce-summary-content">
              <span>Today's Bounces</span>
              <strong>
                {todayChequeBounces.length}
              </strong>
              <small>
                {new Date().toLocaleDateString(
                  "en-GB"
                )}
              </small>
            </div>

            <div className="cheque-bounce-card-decoration" />
          </div>

          <div className="cheque-bounce-summary-card">
            <div className="cheque-bounce-summary-icon blue">
              <ReceiptText size={19} />
            </div>

            <div className="cheque-bounce-summary-content">
              <span>Total Bounces</span>
              <strong>
                {chequeBounceListTotalRecords}
              </strong>
              <small>All Time</small>
            </div>

            <div className="cheque-bounce-card-decoration" />
          </div>

          <div className="cheque-bounce-summary-card">
            <div className="cheque-bounce-summary-icon orange">
              <Wallet size={19} />
            </div>

            <div className="cheque-bounce-summary-content">
              <span>Cheque Amount</span>
              <strong>
                ₹
                {totalChequeAmount.toLocaleString(
                  "en-IN",
                  {
                    minimumFractionDigits: 2,
                    maximumFractionDigits: 2,
                  }
                )}
              </strong>
              <small>Filtered Result</small>
            </div>

            <div className="cheque-bounce-card-decoration" />
          </div>

          <div className="cheque-bounce-summary-card">
            <div className="cheque-bounce-summary-icon red">
              <CircleX size={19} />
            </div>

            <div className="cheque-bounce-summary-content">
              <span>Bounce Charges</span>
              <strong>
                ₹
                {totalBounceCharges.toLocaleString(
                  "en-IN",
                  {
                    minimumFractionDigits: 2,
                    maximumFractionDigits: 2,
                  }
                )}
              </strong>
              <small>Filtered Result</small>
            </div>

            <div className="cheque-bounce-card-decoration" />
          </div>

          <div className="cheque-bounce-summary-card">
            <div className="cheque-bounce-summary-icon violet">
              <Wallet size={19} />
            </div>

            <div className="cheque-bounce-summary-content">
              <span>Total Bounce Value</span>
              <strong>
                ₹
                {totalBounceAmount.toLocaleString(
                  "en-IN",
                  {
                    minimumFractionDigits: 2,
                    maximumFractionDigits: 2,
                  }
                )}
              </strong>
              <small>Filtered Result</small>
            </div>

            <div className="cheque-bounce-card-decoration" />
          </div>
        </div>

        {/* SEARCH AND FILTER */}

        <div className="cheque-bounce-toolbar">
          <div className="cheque-bounce-search-box">
            <Search size={15} />

            <input
              type="text"
              value={chequeBounceListSearch}
              placeholder="Search cheque, party, bank, transaction..."
              onChange={(event) =>
                setChequeBounceListSearch(
                  event.target.value
                )
              }
            />

            {chequeBounceListSearch && (
              <button
                type="button"
                className="cheque-bounce-clear-search"
                onClick={() =>
                  setChequeBounceListSearch("")
                }
              >
                ×
              </button>
            )}
          </div>

          <button
            type="button"
            className={`cheque-bounce-filter-button ${chequeBounceFiltersVisible
              ? "active"
              : chequeBounceActiveFilterCount > 0
                ? "has-active-filters"
                : ""
              }`}
            aria-expanded={chequeBounceFiltersVisible}
            onClick={() =>
              setChequeBounceFiltersVisible(
                (previous) => !previous
              )
            }
          >
            <SlidersHorizontal size={15} />

            Apply Filter

            {chequeBounceActiveFilterCount >
              0 && (
                <span className="cheque-bounce-filter-count">
                  {chequeBounceActiveFilterCount}
                </span>
              )}

            <ChevronDown
              size={14}
              className={
                chequeBounceFiltersVisible
                  ? "cheque-bounce-filter-chevron open"
                  : "cheque-bounce-filter-chevron"
              }
            />
          </button>
        </div>

        {chequeBounceFiltersVisible && (
          <div className="cheque-bounce-filter-panel">
            <div className="cheque-bounce-filter-field">
              <label>From Date</label>

              <input
                type="date"
                value={
                  chequeBounceDraftFilters.fromDate
                }
                onChange={(event) =>
                  handleChequeBounceDraftFilterChange(
                    "fromDate",
                    event.target.value
                  )
                }
              />
            </div>

            <div className="cheque-bounce-filter-field">
              <label>To Date</label>

              <input
                type="date"
                value={
                  chequeBounceDraftFilters.toDate
                }
                onChange={(event) =>
                  handleChequeBounceDraftFilterChange(
                    "toDate",
                    event.target.value
                  )
                }
              />
            </div>

            <div className="cheque-bounce-filter-field">
              <label>Party Name</label>

              <input
                type="text"
                value={
                  chequeBounceDraftFilters.party
                }
                placeholder="Enter party name"
                onChange={(event) =>
                  handleChequeBounceDraftFilterChange(
                    "party",
                    event.target.value
                  )
                }
              />
            </div>

            <div className="cheque-bounce-filter-field">
              <label>Bank Name</label>

              <input
                type="text"
                value={
                  chequeBounceDraftFilters.bank
                }
                placeholder="Enter bank name"
                onChange={(event) =>
                  handleChequeBounceDraftFilterChange(
                    "bank",
                    event.target.value
                  )
                }
              />
            </div>

            <div className="cheque-bounce-filter-field">
              <label>Cheque No</label>

              <input
                type="text"
                value={
                  chequeBounceDraftFilters.chequeNo
                }
                placeholder="Enter cheque no"
                onChange={(event) =>
                  handleChequeBounceDraftFilterChange(
                    "chequeNo",
                    event.target.value
                  )
                }
                onKeyDown={(event) => {
                  if (event.key === "Enter") {
                    event.preventDefault();
                    applyChequeBounceFilters();
                  }
                }}
              />
            </div>

            {statusFilter("cheque-bounce-filter-field", chequeBounceDraftFilters.status, handleChequeBounceDraftFilterChange)}

            <div className="cheque-bounce-filter-actions">
              <button
                type="button"
                className="cheque-bounce-filter-clear-button"
                onClick={
                  clearChequeBounceFilters
                }
              >
                Clear
              </button>

              <button
                type="button"
                className="cheque-bounce-filter-apply-button"
                onClick={
                  applyChequeBounceFilters
                }
              >
                <SlidersHorizontal size={14} />
                Apply Filter
              </button>
            </div>
          </div>
        )}

        {/* TABLE */}

        <div className="cheque-bounce-table-card">
          <div className="cheque-bounce-table-scroll">
            <table className="cheque-bounce-table">
              <thead>
                <tr>
                  <th className="cheque-bounce-sr-column">
                    SrNo
                  </th>
                  <th>Trn Date</th>
                  <th>Trn Series</th>
                  <th>Trn No</th>
                  <th>Account Name Dr</th>
                  <th>Account Name Cr</th>
                  <th>Cheque No</th>
                  <th>Cheque Date</th>
                  <th className="cheque-bounce-amount-column">
                    Cheque Amount
                  </th>
                  <th className="cheque-bounce-amount-column">
                    Bounce Charges
                  </th>
                  <th className="cheque-bounce-amount-column">
                    Total Amount
                  </th>
                  <th>Rec Series</th>
                  <th>Rec No</th>
                  <th>Narration</th>
                  <th>Status</th>
                  <th className="cheque-bounce-actions-column">
                    Actions
                  </th>
                </tr>
              </thead>
              <tbody>
                {chequeBounceListLoading ? (
                  <tr>
                    <td
                      colSpan={16}
                      className="cheque-bounce-empty-row"
                    >
                      <span className="erp-loading-bar erp-loading-bar--inline" aria-hidden="true" /> Loading Cheque Bounce records...
                    </td>
                  </tr>
                ) : paginatedChequeBounceList.length === 0 ? (
                  <tr>
                    <td
                      colSpan="16"
                      className="cheque-bounce-empty"
                    >
                      <strong>
                        No cheque bounce records found
                      </strong>

                      <span>
                        {chequeBounceListSearch ||
                          chequeBounceActiveFilterCount >
                          0
                          ? "Try changing or clearing the filters."
                          : "Click New Cheque Bounce to create a record."}
                      </span>
                    </td>
                  </tr>
                ) : (
                  paginatedChequeBounceList.map(
                    (chequeBounce, index) => {
                      const totalAmount =
                        Number(
                          chequeBounce.totalAmt ||
                          (Number(
                            chequeBounce.chequeAmt
                          ) || 0) +
                          (Number(
                            chequeBounce.chqBounceCharges
                          ) || 0)
                        );

                      return (
                        <tr
                          key={
                            chequeBounce.id ||
                            `${chequeBounce.trnSeries}-${chequeBounce.chqBounceNo}-${index}`
                          }
                        >
                          <td className="cheque-bounce-sr-column">
                            {chequeBounceListStartRecord +
                              index}
                          </td>

                          <td>
                            {chequeBounce.chqBounceDate ||
                              "-"}
                          </td>

                          <td className="cheque-bounce-series">
                            {chequeBounce.trnSeries ||
                              "CHB"}
                          </td>

                          <td className="cheque-bounce-number">
                            {chequeBounce.chqBounceNo ||
                              chequeBounce.trnNo ||
                              "-"}
                          </td>

                          <td className="cheque-bounce-party">
                            {chequeBounce.accountNameDr ||
                              chequeBounce.partyName ||
                              "-"}
                          </td>

                          <td className="cheque-bounce-bank">
                            {chequeBounce.accountNameCr ||
                              chequeBounce.bankName ||
                              "-"}
                          </td>

                          <td>
                            {chequeBounce.chequeNo ||
                              "-"}
                          </td>

                          <td>
                            {chequeBounce.chequeDate ||
                              "-"}
                          </td>

                          <td className="cheque-bounce-amount-column">
                            ₹
                            {Number(
                              chequeBounce.chequeAmt ||
                              0
                            ).toLocaleString(
                              "en-IN",
                              {
                                minimumFractionDigits: 2,
                                maximumFractionDigits: 2,
                              }
                            )}
                          </td>

                          <td className="cheque-bounce-amount-column">
                            ₹
                            {Number(
                              chequeBounce.chqBounceCharges ||
                              0
                            ).toLocaleString(
                              "en-IN",
                              {
                                minimumFractionDigits: 2,
                                maximumFractionDigits: 2,
                              }
                            )}
                          </td>

                          <td className="cheque-bounce-amount-column">
                            ₹
                            {totalAmount.toLocaleString(
                              "en-IN",
                              {
                                minimumFractionDigits: 2,
                                maximumFractionDigits: 2,
                              }
                            )}
                          </td>

                          <td>
                            {chequeBounce.recSeries ||
                              "REC"}
                          </td>

                          <td>
                            {chequeBounce.recNo ||
                              chequeBounce.receiptNo ||
                              "-"}
                          </td>

                          <td className="cheque-bounce-narration">
                            {chequeBounce.narration ||
                              "-"}
                          </td>

                          <td>{statusBadge(chequeBounce.status === "LEGACY_REVIEW" ? "Not verified" : voucherStatus(chequeBounce))}</td>

                          <td className="cheque-bounce-actions-column">
                            <div className="cheque-bounce-row-actions">
                              <button
                                type="button"
                                className="cheque-bounce-action-button view"
                                title="View Cheque Bounce"
                                onClick={() => {
                                  editChequeBounce(
                                    chequeBounce,
                                    { readOnly: true }
                                  );
                                }}
                              >
                                <Eye size={16} />
                              </button>
{chequeBouncePermission.delete && chequeBounce.status === "ACTIVE" && (
                              <button
                                type="button"
                                className="cheque-bounce-action-button delete"
                                title="Reverse this bounce (entered by mistake)"
                                aria-label={`Reverse bounce ${chequeBounce.chqBounceNo || chequeBounce.trnNo}`}
                                onClick={() => reverseChequeBounce(chequeBounce)}
                              >
                                <RotateCcw size={16} />
                              </button>
)}
                            </div>
                          </td>
                        </tr>
                      );
                    }
                  )
                )}
              </tbody>
            </table>
          </div>

          {/* PAGINATION */}

          <div className="cheque-bounce-pagination-footer">
            <div className="cheque-bounce-pagination-info">
              Showing{" "}
              <strong>
                {chequeBounceListStartRecord}
              </strong>{" "}
              to{" "}
              <strong>
                {chequeBounceListEndRecord}
              </strong>{" "}
              of{" "}
              <strong>
                {chequeBounceListTotalRecords}
              </strong>{" "}
              entries
            </div>

            <div className="cheque-bounce-pagination-controls">
              <select
                value={
                  chequeBounceListRowsPerPage
                }
                disabled={
                  chequeBounceListLoading
                }
                onChange={(event) => {
                  setChequeBounceListRowsPerPage(
                    Number(
                      event.target.value
                    )
                  );

                  setChequeBounceListCurrentPage(
                    1
                  );
                }}
              >
                <option value={10}>10</option>
                <option value={20}>20</option>
                <option value={50}>50</option>
                <option value={100}>100</option>
              </select>

              <div className="cheque-bounce-pagination">
                <button
                  type="button"
                  disabled={
                    chequeBounceListLoading ||
                    chequeBounceListCurrentPage >=
                    chequeBounceListTotalPages
                  }
                  onClick={() =>
                    setChequeBounceListCurrentPage(
                      (previous) =>
                        Math.min(
                          previous + 1,
                          chequeBounceListTotalPages
                        )
                    )
                  }
                >
                  <ChevronRight size={15} />
                </button>

                {getChequeBouncePaginationPages().map(
                  (pageNumber) => (
                    <button
                      type="button"
                      key={pageNumber}
                      disabled={
                        chequeBounceListLoading
                      }
                      className={
                        pageNumber ===
                          chequeBounceListCurrentPage
                          ? "active"
                          : ""
                      }
                      onClick={() =>
                        setChequeBounceListCurrentPage(
                          pageNumber
                        )
                      }
                    >
                      {pageNumber}
                    </button>
                  )
                )}

                <button
                  type="button"
                  disabled={
                    chequeBounceListLoading ||
                    chequeBounceListCurrentPage <= 1
                  }
                  onClick={() =>
                    setChequeBounceListCurrentPage(
                      (previous) =>
                        Math.max(
                          previous - 1,
                          1
                        )
                    )
                  }
                >
                  <ChevronLeft size={15} />
                </button>
              </div>
            </div>
          </div>
        </div>
      </div>
    );
  };
  /* =========================================================
   CHEQUE BOUNCE LIST FILTER + PAGINATION
   ========================================================= */

  /* =========================================================
     CHEQUE BOUNCE LIST ROWS
  
     Search, filtering and pagination are now
     performed by the backend.
     ========================================================= */

  const chequeBounceListRows =
    Array.isArray(
      state.chequeBounces
    )
      ? state.chequeBounces
      : [];

  const filteredChequeBounceList =
    chequeBounceListRows;

  const paginatedChequeBounceList =
    chequeBounceListRows;

  const chequeBounceActiveFilterCount = [
    chequeBounceAppliedFilters.fromDate,
    chequeBounceAppliedFilters.toDate,
    chequeBounceAppliedFilters.party,
    chequeBounceAppliedFilters.bank,
    chequeBounceAppliedFilters.chequeNo,
    chequeBounceAppliedFilters.status,
  ].filter((value) =>
    String(value || "").trim()
  ).length;

  const chequeBounceTotalPages =
    chequeBounceListTotalPages;

  const chequeBounceSafePage =
    chequeBounceListCurrentPage;

  const chequeBounceShowingFrom =
    chequeBounceListStartRecord;

  const chequeBounceShowingTo =
    chequeBounceListEndRecord;

  const getChequeBouncePaginationPages =
    () => {
      const pages = [];

      const startPage =
        Math.max(
          1,
          chequeBounceListCurrentPage -
          2
        );

      const endPage =
        Math.min(
          chequeBounceListTotalPages,
          chequeBounceListCurrentPage +
          2
        );

      for (
        let pageNumber =
          startPage;

        pageNumber <=
        endPage;

        pageNumber += 1
      ) {
        pages.push(
          pageNumber
        );
      }

      return pages;
    };
  // Cheque Bounce Form
  // =========================================================
  // CHEQUE BOUNCE FORM — RECEIPT STYLE UI
  // =========================================================

  const renderChequeBounceForm = () => (
    <div className="cheque-bounce-billing-page" data-erp-editable-form="cheque-bounce">
      <div className="cheque-bounce-card">

        {/* ================= TOP TITLE BAR ================= */}

        <div className="cheque-bounce-topbar">
          <div className="cheque-bounce-title-area">
            <h2>
              {editChequeBounceId
                ? isFormReadOnly ? "Cheque Bounce" : "Edit Cheque Bounce"
                : "Cheque Bounce Entry"}
            </h2>

            <span className="cheque-bounce-status-badge">
              {isFormReadOnly ? "View Entry" : editChequeBounceId ? "Edit Entry" : "New Entry"}
            </span>
          </div>

          <div className="cheque-bounce-top-actions">
            <button
              type="button"
              className="cheque-bounce-save-btn"
              onClick={() => runTransactionSave(saveChequeBounce)}
              disabled={transactionSaveBusy}
            >
              <Save size={14} />{" "}
              {editChequeBounceId
                ? "Update"
                : "Save"}
            </button>

            <button
              type="button"
              className="erp-form-cancel-button"
              aria-label="Cancel cheque bounce form"
              disabled={transactionSaveBusy}
              onClick={() => requestTransactionFormExit(() => {
                resetChequeBounceForm();
                openTransactionList("Cheque Bounce");
              })}
            >
              <X size={14} /> Cancel
            </button>
          </div>
        </div>

        {/* ================= ENTRY SECTION ================= */}

        <section className="cheque-bounce-entry-section">
          <div className="cheque-bounce-section-heading">
            <span className="cheque-bounce-section-dot" />

            <h3>Cheque Bounce Details</h3>

            <div className="cheque-bounce-header-status">
              <span>
                Transaction Series:
                <strong>
                  {chequeBounceFormData.trnSeries || "-"}
                </strong>
              </span>

              <span>
                Bounce No:
                <strong>
                  {chequeBounceFormData.trnNo || "-"}
                </strong>
              </span>
            </div>
          </div>

          <div className="cheque-bounce-header-grid">

            {/* ================= FIRST ROW ================= */}

            <div className="cheque-bounce-field">
              <label>
                Chq Bounce Date <span>*</span>
              </label>

              <input
                type="date"
                name="chqBounceDate"
                value={chequeBounceFormData.chqBounceDate || ""}
                onChange={handleChequeBounceInput}
              />
            </div>

            <div className="cheque-bounce-field">
              <label>
                Trn Series <span>*</span>
              </label>

              <input
                type="text"
                name="trnSeries"
                value={chequeBounceFormData.trnSeries || ""}
                onChange={handleSeriesChange}
                placeholder="Enter series"
                autoComplete="off"
              />
            </div>

            <div className="cheque-bounce-field">
              <label>Chq Bounce No.</label>

           <input
  type="text"
  inputMode="numeric"
  name="chqBounceNo"
  value={
    chequeBounceFormData.chqBounceNo ||
    ""
  }
  readOnly={
    autoVoucherNo === true ||
    Boolean(editChequeBounceId)
  }
  placeholder={
    autoVoucherNo === true
      ? "Auto generated"
      : "Enter bounce number"
  }
  className={
    autoVoucherNo === true ||
    editChequeBounceId
      ? "cheque-bounce-readonly"
      : ""
  }
  onChange={(event) => {
    if (
      autoVoucherNo === true ||
      editChequeBounceId
    ) {
      return;
    }

    const enteredNumber =
      cleanVoucherNumber(
        event.target.value
      );

    setChequeBounceFormData(
      (previous) => ({
        ...previous,

        chqBounceNo:
          enteredNumber,

        trnNo:
          enteredNumber,

        isAutoGenerated: false,
      })
    );
  }}
/>
            </div>

            <div className="cheque-bounce-field">
              <label>
                Party Name <span>*</span>
              </label>

              <input
                type="text"
                name="partyName"
                value={chequeBounceFormData.partyName || ""}
                readOnly
                tabIndex={-1}
                placeholder="Filled from the cheque"
                className="cheque-bounce-readonly"
              />
            </div>

            <div className="cheque-bounce-field">
              <label>
                Cheque No. <span>*</span>
              </label>

              <input
                type="text"
                name="chequeNo"
                value={chequeBounceFormData.chequeNo || ""}
                onChange={handleChequeBounceInput}
                readOnly={Boolean(editChequeBounceId)}
                onBlur={findBounceCheque}
                onKeyDown={(event) => {
                  if (event.key !== "Enter") return;
                  event.preventDefault();
                  findBounceCheque();
                }}
                placeholder="Enter cheque no"
                autoComplete="off"
              />
            </div>

            <div className="cheque-bounce-field">
              <label>Cheque Date</label>

              <input
                type="date"
                name="chequeDate"
                value={chequeBounceFormData.chequeDate || ""}
                readOnly
                className="cheque-bounce-readonly"
              />
            </div>

            {bounceCheques.message && (
              <div className="cheque-bounce-choice" role="status">
                <p>{bounceCheques.message}</p>
                {bounceCheques.rows.length > 0 && (
                  <table>
                    <thead><tr><th>Customer</th><th>Bank</th><th>Cheque Date</th><th>Amount</th><th>Receipt</th><th>Status</th><th /></tr></thead>
                    <tbody>
                      {bounceCheques.rows.map((row) => (
                        <tr key={row.receiptId}>
                          <td>{row.partyName}{row.partyCode ? ` (${row.partyCode})` : ""}</td>
                          <td>{row.drawerBankName || row.bankName || "-"}</td>
                          <td>{row.chequeDate || "-"}</td>
                          <td className="amount-cell">₹{Number(row.chequeAmt || 0).toFixed(2)}</td>
                          <td>{voucherLabel(row.receiptSeries, row.receiptNo)} / {row.receiptDate}</td>
                          <td>{chequeStateText(row.status)}</td>
                          <td><button type="button" disabled={!canBounceCheque(row)} title={canBounceCheque(row) ? "Use this cheque" : "Only a presented cheque can be returned"} onClick={() => chooseBounceCheque(row)}>Choose</button></td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                )}
              </div>
            )}

            {/* ================= SECOND ROW ================= */}

            <div className="cheque-bounce-field">
              <label>Cheque Amount</label>

              <input
                type="number"
                name="chequeAmt"
                value={chequeBounceFormData.chequeAmt || ""}
                readOnly
                step="0.01"
                className="cheque-bounce-readonly cheque-bounce-number"
              />
            </div>

            <div className="cheque-bounce-field">
              <label>
                Bounce Charges <span>*</span>
              </label>

              <input
                type="number"
                name="chqBounceCharges"
                value={
                  chequeBounceFormData.chqBounceCharges ?? "0.00"
                }
                onChange={handleChequeBounceInput}
                min="0"
                step="0.01"
                className="cheque-bounce-number"
              />
            </div>

            <div className="cheque-bounce-field">
              <label>Total Amount</label>

              <input
                type="text"
                name="totalAmt"
                value={chequeBounceFormData.totalAmt || ""}
                readOnly
                className="cheque-bounce-total-input"
              />
            </div>

            <div className="cheque-bounce-field">
              <label>Clearing Date</label>

              <input
                type="date"
                name="clearingDate"
                value={chequeBounceFormData.clearingDate || ""}
                readOnly
                className="cheque-bounce-readonly"
              />
            </div>

            <div className="cheque-bounce-field">
              <label>Receipt No.</label>

              <input
                type="text"
                name="receiptNo"
                value={chequeBounceFormData.receiptNo || ""}
                readOnly
                className="cheque-bounce-readonly"
              />
            </div>

            <div className="cheque-bounce-field">
              <label>
                Bank Name <span>*</span>
              </label>

              <select
                name="bankName"
                value={chequeBounceFormData.bankName || ""}
                onChange={handleChequeBounceInput}
                disabled
                title="The bank recorded on the receipt"
              >
                <option value="">Select Bank</option>
                {chequeBounceFormData.bankName && (
                  <option value={chequeBounceFormData.bankName}>{chequeBounceFormData.bankName}</option>
                )}
              </select>
            </div>
          </div>
        </section>

        {/* ================= SUMMARY SECTION ================= */}

        <section className="cheque-bounce-summary-section">
          <div className="cheque-bounce-summary-heading">
            <div className="cheque-bounce-summary-title">
              <span className="cheque-bounce-section-dot" />
              <h3>Cheque Bounce Summary</h3>
            </div>

            <span className="cheque-bounce-summary-party">
              Party:
              <strong>
                {chequeBounceFormData.partyName || "-"}
              </strong>
            </span>
          </div>

          <div className="cheque-bounce-summary-grid">
            <div className="cheque-bounce-summary-card">
              <span>Cheque Amount</span>

              <strong>
                ₹
                {Number(
                  chequeBounceFormData.chequeAmt || 0
                ).toLocaleString("en-IN", {
                  minimumFractionDigits: 2,
                  maximumFractionDigits: 2
                })}
              </strong>
            </div>

            <div className="cheque-bounce-summary-card warning">
              <span>Bounce Charges</span>

              <strong>
                ₹
                {Number(
                  chequeBounceFormData.chqBounceCharges || 0
                ).toLocaleString("en-IN", {
                  minimumFractionDigits: 2,
                  maximumFractionDigits: 2
                })}
              </strong>
            </div>

            <div className="cheque-bounce-summary-card total">
              <span>Total Amount</span>

              <strong>
                ₹
                {Number(
                  chequeBounceFormData.totalAmt || 0
                ).toLocaleString("en-IN", {
                  minimumFractionDigits: 2,
                  maximumFractionDigits: 2
                })}
              </strong>
            </div>

            <div className="cheque-bounce-summary-card">
              <span>Receipt No.</span>

              <strong>
                {chequeBounceFormData.receiptNo || "-"}
              </strong>
            </div>

            <div className="cheque-bounce-summary-card">
              <span>Clearing Date</span>

              <strong>
                {chequeBounceFormData.clearingDate || "-"}
              </strong>
            </div>

            <div className="cheque-bounce-summary-card">
              <span>Bank</span>

              <strong>
                {chequeBounceFormData.bankName || "-"}
              </strong>
            </div>
          </div>

          <div className="cheque-bounce-narration-row">
            <input
              type="text"
              name="narration"
              value={chequeBounceFormData.narration || ""}
              onChange={handleChequeBounceInput}
              placeholder="Enter narration details..."
            />
          </div>
        </section>
      </div>
    </div>
  );

  const printPDCDocket = async (docket) => {
    const id = docket._id || docket.id || docket.header?._id;
    if (!id) return alert("This PDC docket has no saved reference.");
    const request = new AbortController();
    pdcPrintRequest.current?.abort();
    pdcPrintRequest.current = request;
    setPdcPrintPreview(null);
    setPdcPrintReady(false);
    if (!pdcPrintDialog.current.open) pdcPrintDialog.current.showModal();

    try {
      const response = await secureFetch(`${API_URL}/transaction/pdc-docket/${encodeURIComponent(id)}/print`, {
        signal: request.signal,
      });
      const result = await response.json();
      if (!response.ok || !result.success) throw new Error(result.message || "Unable to load PDC print details.");
      if (!request.signal.aborted) setPdcPrintPreview({ html: renderPdcDocketPrint(result) });
    } catch (error) {
      if (!request.signal.aborted) setPdcPrintPreview({ error: error.message || "Unable to print the PDC docket." });
    }
  };
  /* =========================================================
   PDC DOCKET FILTERING AND PAGINATION
   ========================================================= */
  /* =========================================================
     PDC DOCKET LIST ROWS
  
     Search, filters and pagination are now
     performed by the backend.
     ========================================================= */

  const pdcDocketListRows =
    Array.isArray(
      state.pdcDockets
    )
      ? state.pdcDockets
      : [];

  /*
   * The backend has already filtered the records
   * and returned only the requested page.
   */
  const filteredPDCDocketList =
    pdcDocketListRows;

  const paginatedPDCDocketList =
    pdcDocketListRows;

  const pdcDocketActiveFilterCount = [
    pdcDocketAppliedFilters.fromDepositDate,
    pdcDocketAppliedFilters.toDepositDate,
    pdcDocketAppliedFilters.houseBank,
    pdcDocketAppliedFilters.pdcType,
    pdcDocketAppliedFilters.docketNo,
    pdcDocketAppliedFilters.status,
  ].filter((value) =>
    String(value || "").trim()
  ).length;

  /*
   * Keep these aliases because the current JSX
   * already uses these variable names.
   */
  const pdcDocketTotalPages =
    pdcDocketListTotalPages;

  const pdcDocketSafePage =
    pdcDocketListCurrentPage;

  const pdcDocketShowingFrom =
    pdcDocketListStartRecord;

  const pdcDocketShowingTo =
    pdcDocketListEndRecord;

  const getPDCDocketPaginationPages =
    () => {
      const pages = [];

      const startPage =
        Math.max(
          1,
          pdcDocketListCurrentPage -
          2
        );

      const endPage =
        Math.min(
          pdcDocketListTotalPages,
          pdcDocketListCurrentPage +
          2
        );

      for (
        let pageNumber =
          startPage;

        pageNumber <=
        endPage;

        pageNumber += 1
      ) {
        pages.push(
          pageNumber
        );
      }

      return pages;
    };

  // PDC Docket List
  const renderPDCDocketList = () => {
    const today = businessDateIST();
    const activeDocketRows = pdcDocketListRows.filter((row) => docketStatus(row) !== "Cancelled");

    const todayDocketCount =
      activeDocketRows.filter((docket) => {
        const header =
          docket.header || docket || {};

        return (
          String(header.depositDate || "")
            .slice(0, 10) === today
        );
      }).length;

    const totalDocketAmount =
      activeDocketRows.reduce(
        (total, docket) => {
          const header =
            docket.header || docket || {};

          return (
            total +
            (Number(header.totalAmount) || 0)
          );
        },
        0
      );

    const totalChequeCount =
      activeDocketRows.reduce(
        (total, docket) => {
          const header =
            docket.header || docket || {};

          return (
            total +
            (Number(header.totalCheques) || 0)
          );
        },
        0
      );

    const clearedDocketCount =
      activeDocketRows.filter(
        (docket) => {
          const header =
            docket.header || docket || {};

          return Boolean(
            String(
              header.clearingDate || ""
            ).trim()
          );
        }
      ).length;

    return (
      <div className="erp-transaction-list-page pdc-docket-premium-list-page">
        <div className="pdc-docket-premium-heading">
          <div className="pdc-docket-premium-title">
            <h2>PDC Docket List</h2>

            <p>
              Manage post-dated cheque deposit
              dockets
            </p>
          </div>

          <div className="pdc-docket-heading-actions">
              {pdcDocketPermission.add && (
            <button
              type="button"
              className="pdc-docket-main-button pdc-docket-add-button"
              onClick={() => {
                resetPDCDocketForm();
                openTransactionEntry("PDC Docket");
              }}
            >
              <Plus size={16} />
              New PDC Docket
            </button>
              )}
            {pdcDocketPermission.export && exportButtons("PDCDocket", "/transaction/pdc-docket/list", { search: pdcDocketListSearchDebounced, ...pdcDocketAppliedFilters },
              "pdc-docket-main-button pdc-docket-excel-button", "pdc-docket-main-button pdc-docket-pdf-button", 16)}

            <button
              type="button"
              className="pdc-docket-main-button pdc-docket-print-list-button"
              onClick={() => window.print()}
            >
              <Printer size={16} />
              Print List
            </button>
          </div>
        </div>

        <div className="pdc-docket-summary-grid">
          <div className="pdc-docket-summary-card">
            <div className="pdc-docket-summary-icon blue">
              <CalendarDays size={20} />
            </div>

            <div className="pdc-docket-summary-content">
              <span>Today's Dockets</span>
              <strong>{todayDocketCount}</strong>
              <small>
                {new Date().toLocaleDateString(
                  "en-GB"
                )}
              </small>
            </div>
          </div>

          <div className="pdc-docket-summary-card">
            <div className="pdc-docket-summary-icon violet">
              <ReceiptText size={20} />
            </div>

            <div className="pdc-docket-summary-content">
              <span>Total Dockets</span>
              <strong>
                {pdcDocketListRows.length}
              </strong>
              <small>All records</small>
            </div>
          </div>

          <div className="pdc-docket-summary-card">
            <div className="pdc-docket-summary-icon green">
              <Wallet size={20} />
            </div>

            <div className="pdc-docket-summary-content">
              <span>Total Amount</span>
              <strong>
                ₹
                {totalDocketAmount.toLocaleString(
                  "en-IN",
                  {
                    minimumFractionDigits: 2,
                    maximumFractionDigits: 2,
                  }
                )}
              </strong>
              <small>Filtered records</small>
            </div>
          </div>

          <div className="pdc-docket-summary-card">
            <div className="pdc-docket-summary-icon orange">
              <ReceiptText size={20} />
            </div>

            <div className="pdc-docket-summary-content">
              <span>Total Cheques</span>
              <strong>{totalChequeCount}</strong>
              <small>Filtered records</small>
            </div>
          </div>

          <div className="pdc-docket-summary-card">
            <div className="pdc-docket-summary-icon cyan">
              <CircleCheck size={20} />
            </div>

            <div className="pdc-docket-summary-content">
              <span>Cleared Dockets</span>
              <strong>{clearedDocketCount}</strong>
              <small>With clearing date</small>
            </div>
          </div>
        </div>

        <div className="pdc-docket-list-toolbar">
          <div className="pdc-docket-search-box">
            <Search size={16} />

            <input
              type="text"
              value={
                pdcDocketListSearch
              }
              placeholder="Search docket, bank, series or narration."
              onChange={(event) => {
                setPDCDocketListSearch(
                  event.target.value
                );

                setPDCDocketListCurrentPage(
                  1
                );
              }}
            />

            {pdcDocketListSearch && (
              <button
                type="button"
                className="pdc-docket-clear-search"
                onClick={() =>
                  setPDCDocketListSearch("")
                }
              >
                ×
              </button>
            )}
          </div>

          <button
            type="button"
            className={`pdc-docket-filter-toggle ${pdcDocketFiltersVisible
              ? "active"
              : pdcDocketActiveFilterCount > 0
                ? "has-active-filters"
                : ""
              }`}
            aria-expanded={pdcDocketFiltersVisible}
            onClick={() =>
              setPDCDocketFiltersVisible(
                (previous) => !previous
              )
            }
          >
            <SlidersHorizontal size={16} />
            Apply Filter

            {pdcDocketActiveFilterCount > 0 && (
              <span className="pdc-docket-filter-count">
                {pdcDocketActiveFilterCount}
              </span>
            )}

            <ChevronDown
              size={15}
              className={
                pdcDocketFiltersVisible
                  ? "pdc-docket-filter-chevron open"
                  : "pdc-docket-filter-chevron"
              }
            />
          </button>
        </div>

        {pdcDocketFiltersVisible && (
          <div className="pdc-docket-filter-panel">
            <div className="pdc-docket-filter-field">
              <label>From Deposit Date</label>

              <input
                type="date"
                value={
                  pdcDocketDraftFilters.fromDepositDate
                }
                onChange={(event) =>
                  handlePDCDocketDraftFilterChange(
                    "fromDepositDate",
                    event.target.value
                  )
                }
              />
            </div>

            <div className="pdc-docket-filter-field">
              <label>To Deposit Date</label>

              <input
                type="date"
                value={
                  pdcDocketDraftFilters.toDepositDate
                }
                onChange={(event) =>
                  handlePDCDocketDraftFilterChange(
                    "toDepositDate",
                    event.target.value
                  )
                }
              />
            </div>

            <div className="pdc-docket-filter-field">
              <label>House Bank</label>

              <input
                type="text"
                value={
                  pdcDocketDraftFilters.houseBank
                }
                placeholder="Enter bank name"
                onChange={(event) =>
                  handlePDCDocketDraftFilterChange(
                    "houseBank",
                    event.target.value
                  )
                }
              />
            </div>

            <div className="pdc-docket-filter-field">
              <label>PDC Type</label>

              <select
                value={
                  pdcDocketDraftFilters.pdcType
                }
                onChange={(event) =>
                  handlePDCDocketDraftFilterChange(
                    "pdcType",
                    event.target.value
                  )
                }
              >
                <option value="">All Types</option>
                <option value="Clearing">
                  Clearing
                </option>
                <option value="Collection">
                  Collection
                </option>
                <option value="Discounting">
                  Discounting
                </option>
              </select>
            </div>

            <div className="pdc-docket-filter-field">
              <label>PDC No</label>

              <input
                type="text"
                value={
                  pdcDocketDraftFilters.docketNo
                }
                placeholder="Enter PDC no"
                onChange={(event) =>
                  handlePDCDocketDraftFilterChange(
                    "docketNo",
                    event.target.value
                  )
                }
                onKeyDown={(event) => {
                  if (event.key === "Enter") {
                    event.preventDefault();
                    applyPDCDocketListFilters();
                  }
                }}
              />
            </div>

            {statusFilter("pdc-docket-filter-field", pdcDocketDraftFilters.status, handlePDCDocketDraftFilterChange)}

            <div className="pdc-docket-filter-actions">
              <button
                type="button"
                className="pdc-docket-filter-clear"
                onClick={
                  clearPDCDocketListFilters
                }
              >
                Clear
              </button>

              <button
                type="button"
                className="pdc-docket-filter-apply"
                onClick={
                  applyPDCDocketListFilters
                }
              >
                <SlidersHorizontal size={15} />
                Apply Filter
              </button>
            </div>
          </div>
        )}

        <div className="pdc-docket-table-card">
          <div className="pdc-docket-table-scroll">
            <table className="pdc-docket-premium-table">
              <thead>
                <tr>
                  <th className="pdc-docket-sr-column">
                    SrNo
                  </th>
                  <th>Deposit Date</th>
                  <th>PDC Series</th>
                  <th>PDC No</th>
                  <th>Status</th>
                  <th>House Bank</th>
                  <th>From Cheque Date</th>
                  <th>To Date</th>
                  <th>PDC Type</th>
                  <th className="pdc-docket-amount-column">
                    Total Amount
                  </th>
                  <th>Total Cheques</th>
                  <th>Clearing Date</th>
                  <th>Narration</th>
                  <th>Add User</th>
                  <th>Add Date</th>
                  <th>Edit User</th>
                  <th>Edit Date</th>
                  <th className="pdc-docket-actions-column">
                    Actions
                  </th>
                </tr>
              </thead>

              <tbody>
                {pdcDocketListLoading ? (
                  <tr>
                    <td
                      colSpan={18}
                      className="pdc-docket-empty-row"
                    >
                      <span className="erp-loading-bar erp-loading-bar--inline" aria-hidden="true" /> Loading PDC Docket records...
                    </td>
                  </tr>
                ) : paginatedPDCDocketList.length === 0 ? (
                  <tr>
                    <td
                      colSpan="18"
                      className="pdc-docket-empty-cell"
                    >
                      <strong>
                        No PDC docket records found
                      </strong>

                      <span>
                        {pdcDocketListSearch ||
                          pdcDocketActiveFilterCount > 0
                          ? "Try changing or clearing the filters."
                          : "Click New PDC Docket to create a docket."}
                      </span>
                    </td>
                  </tr>
                ) : (
                  paginatedPDCDocketList.map(
                    (docket, index) => {
                      const header =
                        docket.header ||
                        docket ||
                        {};

                      return (
                        <tr
                          key={
                            docket._id ||
                            docket.id ||
                            `${header.docSeries}-${header.pdcNo}-${index}`
                          }
                        >
                          <td className="pdc-docket-sr-column">
                            {pdcDocketListStartRecord +
                              index}
                          </td>

                          <td>
                            {header.depositDate ||
                              "-"}
                          </td>

                          <td className="pdc-docket-series">
                            {header.docSeries ||
                              header.pdcSeries ||
                              header.series ||
                              "-"}
                          </td>

                          <td className="pdc-docket-number">
                            {header.pdcNo ||
                              header.docVNo ||
                              "-"}
                          </td>

                          <td title={header.presentedDate ? `Presented on ${header.presentedDate}` : undefined}>{statusBadge(docketStatus(header))}</td>

                          <td className="pdc-docket-bank">
                            {header.houseBank ||
                              header.bankName ||
                              header.houseBankName ||
                              "-"}
                          </td>

                          <td>
                            {header.fromDate || "-"}
                          </td>

                          <td>
                            {header.toDate || "-"}
                          </td>

                          <td>
                            {header.clearingType ||
                              header.pdcType ||
                              "-"}
                          </td>

                          <td className="pdc-docket-amount-column">
                            ₹
                            {Number(
                              header.totalAmount || 0
                            ).toLocaleString(
                              "en-IN",
                              {
                                minimumFractionDigits: 2,
                                maximumFractionDigits: 2,
                              }
                            )}
                          </td>

                          <td className="pdc-docket-cheque-count">
                            {header.totalCheques || 0}
                          </td>

                          <td>
                            {header.clearingDate ||
                              "-"}
                          </td>

                          <td className="pdc-docket-narration">
                            {header.narration || "-"}
                          </td>

                          <td>{header.addUser || "-"}</td>
                          <td>{header.addDate || "-"}</td>
                          <td>{header.editUser || "-"}</td>
                          <td>{header.editDate || "-"}</td>

                          <td className="pdc-docket-actions-column">
                            <div className="pdc-docket-row-actions">
                              <button
                                type="button"
                                className="pdc-docket-action-button view"
                                title="View PDC Docket"
                                onClick={() => {
                                  setIsFormReadOnly(true);
                                  setTransactionFormMode(
                                    (previous) => ({
                                      ...previous,
                                      ["PDC Docket"]: true,
                                    })
                                  );

                                  editPDCDocket(docket);
                                }}
                              >
                                <Eye size={16} />
                              </button>
{pdcDocketPermission.edit && header.documentStatus === "DRAFT" && voucherStatus(header) !== "Cancelled" && ( 
                              <button
                                type="button"
                                className="pdc-docket-action-button edit"
                                title="Edit PDC Docket"
                                onClick={() => {
                                  setTransactionFormMode(
                                    (previous) => ({
                                      ...previous,
                                      ["PDC Docket"]: true,
                                    })
                                  );

                                  editPDCDocket(docket);
                                }}
                              >
                                <Pencil size={16} />
                              </button>
)}

                              <button
                                type="button"
                                className="pdc-docket-action-button print"
                                title="Print PDC Docket"
                                onClick={() =>
                                  printPDCDocket(docket)
                                }
                              >
                                <Printer size={16} />
                              </button>
{pdcDocketPermission.edit && header.documentStatus === "DRAFT" && voucherStatus(header) !== "Cancelled" && (
  <button type="button" disabled={pdcActionPending} className="pdc-docket-present-button" title="Mark this docket as presented to the bank" onClick={() => presentPdcDocket(docket)}>Present</button>
)}
{["PRESENTED", "PARTIALLY_CLEARED", "CLOSED"].includes(header.documentStatus) && (
  <small className="pdc-docket-locked" title="The cheques of this docket are with the bank, so it cannot be edited or cancelled. Record a returned cheque on the Cheque Bounce screen.">Locked</small>
)}
{pdcDocketPermission.delete && header.documentStatus === "DRAFT" && voucherStatus(header) !== "Cancelled" && (
                              <button
                                type="button"
                                className="pdc-docket-action-button delete"
                                title="Delete PDC Docket"
                                disabled={
                                  pdcDocketListLoading
                                }
                                onClick={() =>
                                  deletePDCDocket(
                                    docket._id ||
                                    docket.id
                                  )
                                }
                              >
                                <Trash2 size={16} />
                              </button>
)}
                            </div>
                          </td>
                        </tr>
                      );
                    }
                  )
                )}
              </tbody>
            </table>
          </div>

          <div className="pdc-docket-pagination-footer">
            <div className="pdc-docket-pagination-info">
              Showing{" "}
              <strong>
                {pdcDocketListStartRecord}
              </strong>{" "}
              to{" "}
              <strong>
                {pdcDocketListEndRecord}
              </strong>{" "}
              of{" "}
              <strong>
                {pdcDocketListTotalRecords}
              </strong>{" "}
              entries
            </div>

            <div className="pdc-docket-pagination-controls">
              <select
                value={
                  pdcDocketListRowsPerPage
                }
                disabled={
                  pdcDocketListLoading
                }
                onChange={(event) => {
                  setPDCDocketListRowsPerPage(
                    Number(
                      event.target.value
                    )
                  );

                  setPDCDocketListCurrentPage(
                    1
                  );
                }}
              >
                <option value={10}>
                  10
                </option>

                <option value={20}>
                  20
                </option>

                <option value={50}>
                  50
                </option>

                <option value={100}>
                  100
                </option>
              </select>

              <div className="pdc-docket-page-buttons">
                <button
                  type="button"
                  disabled={
                    pdcDocketListLoading ||
                    pdcDocketListCurrentPage <=
                    1
                  }
                  onClick={() =>
                    setPDCDocketListCurrentPage(
                      (previousPage) =>
                        Math.max(
                          previousPage - 1,
                          1
                        )
                    )
                  }
                >
                  <ChevronLeft size={16} />
                </button>

                {getPDCDocketPaginationPages().map(
                  (pageNumber) => (
                    <button
                      type="button"
                      key={pageNumber}
                      disabled={
                        pdcDocketListLoading
                      }
                      className={
                        pageNumber ===
                          pdcDocketListCurrentPage
                          ? "active"
                          : ""
                      }
                      onClick={() =>
                        setPDCDocketListCurrentPage(
                          pageNumber
                        )
                      }
                    >
                      {pageNumber}
                    </button>
                  )
                )}

                <button
                  type="button"
                  disabled={
                    pdcDocketListLoading ||
                    pdcDocketListCurrentPage >=
                    pdcDocketListTotalPages
                  }
                  onClick={() =>
                    setPDCDocketListCurrentPage(
                      (previousPage) =>
                        Math.min(
                          previousPage + 1,
                          pdcDocketListTotalPages
                        )
                    )
                  }
                >
                  <ChevronRight size={16} />
                </button>
              </div>
            </div>
          </div>
        </div>
      </div>
    );
  };
  // =========================================================
  // PDC DOCKET FORM — RECEIPT STYLE UI
  // =========================================================

  const renderPDCDocketForm = () => (
    <div className="pdc-billing-page" data-erp-editable-form="pdc-docket">
      <div className="pdc-billing-card">

        {/* ================= TOP HEADER ================= */}

        <div className="pdc-billing-topbar">
          <div className="pdc-billing-title-wrap">
            <h2>
              {editPDCDocketId
                ? isFormReadOnly ? "PDC Docket" : "Edit PDC Docket"
                : "PDC Docket Entry"}
            </h2>

            <span className="pdc-billing-badge">
              {isFormReadOnly ? "View Docket" : editPDCDocketId ? "Edit Docket" : "New Docket"}
            </span>
          </div>

          <div className="pdc-billing-header-actions">
            <button
              type="button"
              className="pdc-save-header-btn"
              onClick={() => runTransactionSave(savePDCDocket)}
              disabled={transactionSaveBusy || pdcSaving}
            >
              <Save size={18} /> {pdcSaving ? "Saving…" : editPDCDocketId ? "Update" : "Save"}
            </button>

            <button
              type="button"
              className="pdc-copy-btn"
              aria-label="Copy docket number"
              title="Copy docket number"
              onClick={() => navigator.clipboard?.writeText(String(pdcDocketFormData.docVNo || ""))}
            >
              <Copy size={18} />
            </button>

            <button
              type="button"
              className="erp-form-cancel-button"
              aria-label="Cancel PDC Docket form"
              disabled={transactionSaveBusy || pdcSaving}
              onClick={() => requestTransactionFormExit(() => {
                resetPDCDocketForm();
                openTransactionList("PDC Docket");
              })}
            >
              <X size={14} /> Cancel
            </button>
          </div>
        </div>

        {/* ================= PDC HEADER DETAILS ================= */}

        <section className="pdc-entry-section">
          <div className="pdc-compact-heading"><span aria-hidden="true" /> <h3>PDC Docket Details</h3></div>
          <details className="pdc-entry-help">
            <summary>How to load and select cheques</summary>
            <ol>
              <li>Choose the House Bank: this must match the bank selected on the receipt.</li>
              <li>Enter From Cheque Date and To Cheque Date. Both dates are included; the filter uses the cheque date, not the receipt or deposit date.</li>
              <li>Choose a Clearing Type. The bank on the customer's cheque is compared with the House Bank as described below.</li>
              <li>Matching cheques load automatically when the required filters are entered. You can also click Load Cheques. Changing a filter reloads the grid and clears your selection.</li>
              <li>Select the cheques to include, check the total, and save the docket. Cheques in another active docket are hidden.</li>
            </ol>
            <p>Only active receipts with a cheque number, a matching house bank and a cheque date in the selected range are considered. Deposit Date and Clearing Date do not filter the list.</p>
            <p><strong>Clearing type rules:</strong> Same Bank shows cheques whose drawer bank name matches the House Bank. Local Bank shows those with a different or blank drawer bank name. Outside Bank currently shows both; it does not check location.</p>
            <p>Clearing Date is an optional date copied to the docket rows. Entering it does not confirm that a cheque has passed.</p>
          </details>
          <div className="pdc-header-two-rows">

            {/* ================= FIRST ROW ================= */}

            <div className="pdc-field">
              <label>
                Deposit Date <span>*</span>
              </label>

              <input
                type="date"
                name="depositDate"
                value={pdcDocketFormData.depositDate || ""}
                onChange={handlePDCDocketInput}
              />
            </div>

            <div className="pdc-field">
              <label>
                Doc Series <span>*</span>
              </label>

              <input
                type="text"
                name="docSeries"
                value={pdcDocketFormData.docSeries || ""}
                onChange={handlePDCDocketInput}
                placeholder="Enter series"
              />
            </div>

            <div className="pdc-field">
              <label>
                Doc VNo <span>*</span>
              </label>

             <input
  type="text"
  inputMode="numeric"
  name="docVNo"
  value={
    pdcDocketFormData.docVNo || ""
  }
  readOnly={
    autoVoucherNo === true ||
    Boolean(editPDCDocketId)
  }
  placeholder={
    autoVoucherNo === true
      ? "Auto generated"
      : "Enter docket no"
  }
  onChange={(event) => {
    if (
      autoVoucherNo === true ||
      editPDCDocketId
    ) {
      return;
    }

    setPDCDocketFormData(
      (previous) => ({
        ...previous,

        docVNo:
          cleanVoucherNumber(
            event.target.value
          ),
      })
    );
  }}
/>
            </div>

            <div className="pdc-field">
              <label>
                House Bank <span>*</span>
              </label>

              <select
                name="houseBank"
                value={
                  pdcDocketFormData.houseBank ||
                  ""
                }
                onChange={
                  handlePDCDocketInput
                }
              >
                <option value="">
                  Select Bank
                </option>

                {pdcDocketFormData.houseBank && !pdcDocketBanks.some((account) =>
                  normalizeBankValue(getBankAccountName(account)) === normalizeBankValue(pdcDocketFormData.houseBank)
                ) && <option value={pdcDocketFormData.houseBank}>{pdcDocketFormData.houseBank}</option>}

                {pdcDocketBanks.map(
                  (account, index) => {
                    const bankName =
                      getBankAccountName(
                        account
                      );

                    if (!bankName) {
                      return null;
                    }

                    return (
                      <option
                        key={
                          account._id ||
                          account.id ||
                          `${bankName}-${index}`
                        }
                        value={bankName}
                      >
                        {bankName}
                      </option>
                    );
                  }
                )}
              </select>
              {pdcDocketBanksStatus === "loading" && <small>Loading banks…</small>}
              {pdcDocketBanksStatus === "error" && <small role="alert">Unable to load banks. Reopen PDC Docket to retry.</small>}
            </div>

            <div className="pdc-field">
              <label>
                From Cheque Date <span>*</span>
              </label>

              <input
                type="date"
                name="fromDate"
                value={pdcDocketFormData.fromDate || ""}
                onChange={handlePDCDocketInput}
              />
            </div>

            {/* ================= SECOND ROW ================= */}

            <div className="pdc-field">
              <label>
                To Cheque Date <span>*</span>
              </label>

              <input
                type="date"
                name="toDate"
                value={pdcDocketFormData.toDate || ""}
                onChange={handlePDCDocketInput}
              />
            </div>

            <div className="pdc-field">
              <label>
                Clearing Type <span>*</span>
              </label>

              <select
                name="clearingType"
                value={pdcDocketFormData.clearingType || ""}
                onChange={handlePDCDocketInput}
              >
                <option value="SAME BANK">Same Bank</option>
                <option value="LOCAL BANK">Local Bank</option>
                <option value="OUTSIDE BANK">Outside Bank</option>
              </select>
            </div>

            <div className="pdc-field">
              <label>Clearing Date (optional)</label>

              <input
                type="date"
                name="clearingDate"
                value={pdcDocketFormData.clearingDate || ""}
                onChange={handlePDCDocketInput}
              />
            </div>

            <div className="pdc-field pdc-narration-inline">
              <label>Narration</label>

              <input
                type="text"
                name="narration"
                value={pdcDocketFormData.narration || ""}
                onChange={handlePDCDocketInput}
                placeholder="Enter narration"
              />
            </div>
          </div>
          <p className="pdc-filter-explanation" role="status">
            {pdcDocketFormData.clearingType === "SAME BANK"
              ? "Same Bank: drawer bank name must match the selected House Bank."
              : pdcDocketFormData.clearingType === "LOCAL BANK"
                ? "Local Bank: drawer bank name differs from the House Bank, or is blank; location is not checked."
                : "Outside Bank: all matching drawer banks are shown; location is not checked."}
          </p>
        </section>

        {/* ================= CHEQUE GRID ================= */}

        <section className="pdc-cheque-section">
          <div className="pdc-grid-heading">
            <div className="pdc-grid-heading-actions">
              <div className="pdc-compact-heading-title"><span aria-hidden="true" /> <h3>Cheque Details</h3></div>
              <div className="pdc-grid-count">
                <span>Loaded: <strong>{pdcDocketItems.length}</strong></span>
                {pdcDocketItems.some(item => item.unverified) && (
                  <span>Pending verification: <strong>{pdcDocketItems.filter(item => item.unverified).length}</strong></span>
                )}
                <span>Selected: <strong>{pdcDocketFormData.totalCheques || 0}</strong></span>
                <span>Selected Amount: <strong>₹{Number(pdcDocketFormData.totalAmount || 0).toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</strong></span>
              </div>
              <button
                type="button"
                className="pdc-load-btn"
                onClick={() => loadPDCDocketGrid()}
                disabled={
                  pdcDocketChequesStatus === "loading" ||
                  !pdcDocketFormData.houseBank ||
                  !pdcDocketFormData.fromDate ||
                  !pdcDocketFormData.toDate
                }
              >
                <Plus size={19} />
                {pdcDocketChequesStatus === "loading" ? "Loading…" : "Load Cheques"}
              </button>
              {!isFormReadOnly && chequeVerificationPermission.edit &&
                pdcDocketItems.filter(item => item.unverified).length > 1 &&
                pdcDocketItems.filter(item => item.unverified).length <= 50 && (
                <button type="button" className="pdc-load-btn" disabled={pdcActionPending}
                  onClick={() => verifyPdcCheques(pdcDocketItems.filter(item => item.unverified))}>
                  Verify pending cheques
                </button>
              )}
            </div>
          </div>

          <div className="pdc-grid-scroll">
            <table className="pdc-entry-table">
              <thead>
                <tr>
                  <th
                    style={{
                      width: "48px",
                      textAlign: "center"
                    }}
                  >
                    <input
                      type="checkbox"
                      checked={
                        pdcDocketItems.some(item => item.selectable !== false) &&
                        pdcDocketItems.every(item => item.selectable === false || item.selected === true)
                      }
                      onChange={
                        handlePDCDocketSelectAll
                      }
                      title="Select all cheques"
                    />
                  </th>

                  <th>Sr</th>
                  <th>Cheque No</th>
                  <th>Cheque Date</th>
                  <th>Amount</th>
                  <th>Clearing Date (entered)</th>
                  <th>Rec Series</th>
                  <th>Rec No</th>
                  <th>Rec Trn Bank</th>
                  <th>Branch</th>
                  <th>Party Code</th>
                  <th>Party Name</th>
                </tr>
              </thead>

              <tbody>
                {pdcDocketItems.length === 0 ? (
                  <tr>
                    <td
                      colSpan="12"
                      className="pdc-empty-row"
                    >
                      <div className="pdc-empty-state">
                        <span className="pdc-empty-icon"><FileText size={30} /></span>
                        <strong>
                          {pdcDocketChequesStatus === "loading"
                            ? "Loading matching cheques…"
                            : pdcDocketChequesStatus === "error"
                              ? "Unable to load cheques"
                              : "No cheques to display"}
                        </strong>
                        <span>
                          {pdcDocketChequesMessage || "Select House Bank and a cheque date range to load cheques."}
                        </span>
                      </div>
                    </td>
                  </tr>
                ) : (
                  pdcDocketItems.map(
                    (item, index) => (
                      <tr
                        key={
                          item.id ||
                          item._id ||
                          `${item.chequeNo}-${item.receiptNo}-${index}`
                        }
                        onClick={() =>
                          handlePDCDocketChequeSelect(
                            index
                          )
                        }
                        style={{
                          cursor: "pointer",

                          background:
                            item.selected === true
                              ? "#e8f2ff"
                              : ""
                        }}
                      >
                        <td
                          style={{
                            textAlign: "center"
                          }}
                          onClick={(event) =>
                            event.stopPropagation()
                          }
                        >
                          <input
                            type="checkbox"
                            disabled={item.selectable === false}
                            checked={item.selected === true}
                            onChange={() =>
                              handlePDCDocketChequeSelect(
                                index
                              )
                            }
                          />
                          {item.unverified && <span>Pending verification</span>}
                          {item.unverified && !isFormReadOnly && chequeVerificationPermission.edit && (
                            <button type="button" disabled={pdcActionPending} onClick={() => verifyPdcCheques([item])}>Verify</button>
                          )}
                        </td>

                        <td>{index + 1}</td>

                        <td>{item.chequeNo || "-"}</td>

                        <td>{item.chequeDate || "-"}</td>

                        <td className="pdc-amount-cell">
                          ₹
                          {Number(
                            item.amount || 0
                          ).toLocaleString("en-IN", {
                            minimumFractionDigits: 2,
                            maximumFractionDigits: 2
                          })}
                        </td>

                        <td>{item.clearingDate || "-"}</td>

                        <td>{item.receiptSeries || "-"}</td>

                        <td>{item.receiptNo || "-"}</td>

                        <td>{item.receiptTrnBank || "-"}</td>

                        <td>{item.branch || "-"}</td>

                        <td>{item.partyCode || "-"}</td>

                        <td>{item.partyName || "-"}</td>
                      </tr>
                    ))
                )}
              </tbody>
            </table>
          </div>

          {/* ================= SUMMARY ================= */}

          <div className="pdc-compact-heading pdc-summary-heading"><span aria-hidden="true" /> <h3>PDC Summary</h3></div>
          <div className="pdc-summary-section">
            <div className="pdc-summary-card">
              <span className="pdc-summary-icon"><FileText size={25} /></span>
              <div className="pdc-summary-copy">
                <span>Total Cheques</span>
                <strong>{pdcDocketFormData.totalCheques || 0}</strong>
              </div>
            </div>

            <div className="pdc-summary-card total">
              <span className="pdc-summary-icon"><IndianRupee size={25} /></span>
              <div className="pdc-summary-copy">
                <span>Total Amount</span>
                <strong>₹{Number(pdcDocketFormData.totalAmount || 0).toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</strong>
              </div>
            </div>

            <div className="pdc-summary-card">
              <span className="pdc-summary-icon"><Building2 size={25} /></span>
              <div className="pdc-summary-copy">
                <span>House Bank</span>
                <strong>{pdcDocketFormData.houseBank || "-"}</strong>
              </div>
            </div>

            <div className="pdc-summary-card">
              <span className="pdc-summary-icon"><ArrowLeftRight size={25} /></span>
              <div className="pdc-summary-copy">
                <span>Clearing Type</span>
                <strong>{pdcDocketFormData.clearingType || "-"}</strong>
              </div>
            </div>
          </div>
        </section>
      </div>
    </div>
  );
  /* =========================================================
   CONTRA LIST FILTERING AND PAGINATION
   ========================================================= */

  /* =========================================================
     CONTRA LIST ROWS
  
     Search, filtering and pagination are now
     completed by the backend.
     ========================================================= */

  /* =========================================================
     CONTRA BACKEND LIST DATA
     ========================================================= */

  const contraListRows =
    Array.isArray(state.contra)
      ? state.contra
      : Array.isArray(state.contras)
        ? state.contras
        : [];

  const getContraType = (transaction = {}) =>
    String(
      transaction.transactionType ||
      transaction.type ||
      transaction.tranType ||
      ""
    )
      .trim()
      .toLowerCase();

  const filteredContraList =
    contraListRows;

  const paginatedContraList =
    contraListRows;

  const contraActiveFilterCount = [
    contraAppliedFilters.fromDate,
    contraAppliedFilters.toDate,
    contraAppliedFilters.transactionType,
    contraAppliedFilters.voucherNo,
    contraAppliedFilters.narration,
    contraAppliedFilters.status,
  ].filter((value) =>
    String(value || "").trim()
  ).length;

  /*
   * Keep these aliases because the existing
   * Contra JSX already uses these names.
   */
  const contraTotalPages =
    contraListTotalPages;

  const contraSafePage =
    contraListCurrentPage;

  const contraShowingFrom =
    contraListStartRecord;

  const contraShowingTo =
    contraListEndRecord;

  const getContraPaginationPages =
    () => {
      const pages = [];

      const startPage =
        Math.max(
          1,
          contraListCurrentPage -
          2
        );

      const endPage =
        Math.min(
          contraListTotalPages,
          contraListCurrentPage +
          2
        );

      for (
        let pageNumber =
          startPage;

        pageNumber <=
        endPage;

        pageNumber += 1
      ) {
        pages.push(
          pageNumber
        );
      }

      return pages;
    };

  // Contra List
  const renderContraList = () => {
    const today = businessDateIST();
    const activeContraRows = contraListRows.filter((row) => voucherStatus(row) !== "Cancelled");

    const todayContraCount =
      activeContraRows.filter(
        (transaction) =>
          String(
            transaction.transactionDate ||
            transaction.vDate ||
            ""
          ).slice(0, 10) === today
      ).length;

    const totalContraAmount =
      activeContraRows.reduce(
        (total, transaction) =>
          total +
          (Number(transaction.amount) || 0),
        0
      );

    const depositTransactions =
      activeContraRows.filter(
        (transaction) => {
          const type =
            getContraType(transaction);

          return (
            type.includes("deposit") ||
            type.includes("cash to bank") ||
            type.includes("cash deposit")
          );
        }
      );

    const withdrawalTransactions =
      activeContraRows.filter(
        (transaction) => {
          const type =
            getContraType(transaction);

          return (
            type.includes("withdraw") ||
            type.includes("bank to cash") ||
            type.includes("cash withdrawal")
          );
        }
      );

    const totalDepositAmount =
      depositTransactions.reduce(
        (total, transaction) =>
          total +
          (Number(transaction.amount) || 0),
        0
      );

    const totalWithdrawalAmount =
      withdrawalTransactions.reduce(
        (total, transaction) =>
          total +
          (Number(transaction.amount) || 0),
        0
      );

    return (
      <div className="erp-transaction-list-page contra-premium-list-page">
        <div className="contra-premium-heading">
          <div className="contra-premium-title">
            <h2>Contra Voucher List</h2>

            <p>
              Manage bank deposits, withdrawals and
              cash transfer transactions
            </p>
          </div>

          <div className="contra-heading-actions">
            {contraPermission.add && (

            <button
              type="button"
              className="contra-main-button contra-add-button"
              onClick={() => {
                resetContraForm();
                openTransactionEntry("Contra");
              }}
            >
              <Plus size={16} />
              New Transaction
            </button>
            )}
            {contraPermission.export && <button
              type="button"
              className="contra-main-button contra-excel-button"
              disabled={contraExporting}
              onClick={() => exportContraList(exportContraToExcel)}
            >
              <FileSpreadsheet size={16} />
              Export Excel
            </button>}

            {contraPermission.export && <button
              type="button"
              className="contra-main-button contra-pdf-button"
              disabled={contraExporting}
              onClick={() => exportContraList(exportContraToPdf)}
            >
              <FileText size={16} />
              Export PDF
            </button>}

            <button
              type="button"
              className="contra-main-button contra-print-button"
              onClick={() => window.print()}
            >
              <Printer size={16} />
              Print List
            </button>
          </div>
        </div>

        <div className="contra-summary-grid">
          <div className="contra-summary-card">
            <div className="contra-summary-icon blue">
              <CalendarDays size={20} />
            </div>

            <div className="contra-summary-content">
              <span>Today's Transactions</span>
              <strong>{todayContraCount}</strong>
              <small>
                {new Date().toLocaleDateString(
                  "en-GB"
                )}
              </small>
            </div>
          </div>

          <div className="contra-summary-card">
            <div className="contra-summary-icon violet">
              <BookOpen size={20} />
            </div>

            <div className="contra-summary-content">
              <span>Total Transactions</span>
              <strong>
                {contraListTotalRecords}
              </strong>
              <small>All records</small>
            </div>
          </div>

          <div className="contra-summary-card">
            <div className="contra-summary-icon cyan">
              <Wallet size={20} />
            </div>

            <div className="contra-summary-content">
              <span>Total Amount</span>

              <strong>
                ₹
                {totalContraAmount.toLocaleString(
                  "en-IN",
                  {
                    minimumFractionDigits: 2,
                    maximumFractionDigits: 2,
                  }
                )}
              </strong>

              <small>Filtered records</small>
            </div>
          </div>

          <div className="contra-summary-card">
            <div className="contra-summary-icon green">
              <ArrowDownLeft size={20} />
            </div>

            <div className="contra-summary-content">
              <span>Bank Deposits</span>

              <strong>
                ₹
                {totalDepositAmount.toLocaleString(
                  "en-IN",
                  {
                    minimumFractionDigits: 2,
                    maximumFractionDigits: 2,
                  }
                )}
              </strong>

              <small>
                {depositTransactions.length}{" "}
                transactions
              </small>
            </div>
          </div>

          <div className="contra-summary-card">
            <div className="contra-summary-icon orange">
              <ArrowUpRight size={20} />
            </div>

            <div className="contra-summary-content">
              <span>Bank Withdrawals</span>

              <strong>
                ₹
                {totalWithdrawalAmount.toLocaleString(
                  "en-IN",
                  {
                    minimumFractionDigits: 2,
                    maximumFractionDigits: 2,
                  }
                )}
              </strong>

              <small>
                {withdrawalTransactions.length}{" "}
                transactions
              </small>
            </div>
          </div>
        </div>

        <div className="contra-list-toolbar">
          <div className="contra-search-box">
            <Search size={16} />

            <input
              type="text"
              value={
                contraListSearch
              }
              placeholder="Search voucher, type, amount or narration"
              onChange={(event) => {
                setContraListSearch(
                  event.target.value
                );

                setContraListCurrentPage(
                  1
                );
              }}
            />

            {contraListSearch && (
              <button
                type="button"
                className="contra-clear-search"
                onClick={() =>
                  setContraListSearch("")
                }
              >
                ×
              </button>
            )}
          </div>

          <button
            type="button"
            className={`contra-filter-toggle ${contraFiltersVisible
              ? "active"
              : contraActiveFilterCount > 0
                ? "has-active-filters"
                : ""
              }`}
            aria-expanded={contraFiltersVisible}
            onClick={() =>
              setContraFiltersVisible(
                (previous) => !previous
              )
            }
          >
            <SlidersHorizontal size={16} />
            Apply Filter

            {contraActiveFilterCount > 0 && (
              <span className="contra-filter-count">
                {contraActiveFilterCount}
              </span>
            )}

            <ChevronDown
              size={15}
              className={
                contraFiltersVisible
                  ? "contra-filter-chevron open"
                  : "contra-filter-chevron"
              }
            />
          </button>
        </div>

        {contraFiltersVisible && (
          <div className="contra-filter-panel">
            <div className="contra-filter-field">
              <label>From Date</label>

              <input
                type="date"
                value={
                  contraDraftFilters.fromDate
                }
                onChange={(event) =>
                  handleContraDraftFilterChange(
                    "fromDate",
                    event.target.value
                  )
                }
              />
            </div>

            <div className="contra-filter-field">
              <label>To Date</label>

              <input
                type="date"
                value={
                  contraDraftFilters.toDate
                }
                onChange={(event) =>
                  handleContraDraftFilterChange(
                    "toDate",
                    event.target.value
                  )
                }
              />
            </div>

            <div className="contra-filter-field">
              <label>Transaction Type</label>

              <select
                value={
                  contraDraftFilters.transactionType
                }
                onChange={(event) =>
                  handleContraDraftFilterChange(
                    "transactionType",
                    event.target.value
                  )
                }
              >
                <option value="">
                  All Types
                </option>

                <option value="deposit">
                  Deposit
                </option>

                <option value="withdrawal">
                  Withdrawal
                </option>

                <option value="cash to bank">
                  Cash to Bank
                </option>

                <option value="bank to cash">
                  Bank to Cash
                </option>
              </select>
            </div>

            <div className="contra-filter-field">
              <label>Voucher No</label>

              <input
                type="text"
                value={
                  contraDraftFilters.voucherNo
                }
                placeholder="Enter voucher no"
                onChange={(event) =>
                  handleContraDraftFilterChange(
                    "voucherNo",
                    event.target.value
                  )
                }
              />
            </div>

            <div className="contra-filter-field">
              <label>Narration</label>

              <input
                type="text"
                value={
                  contraDraftFilters.narration
                }
                placeholder="Enter narration"
                onChange={(event) =>
                  handleContraDraftFilterChange(
                    "narration",
                    event.target.value
                  )
                }
                onKeyDown={(event) => {
                  if (event.key === "Enter") {
                    event.preventDefault();
                    applyContraListFilters();
                  }
                }}
              />
            </div>

            {statusFilter("contra-filter-field", contraDraftFilters.status, handleContraDraftFilterChange)}

            <div className="contra-filter-actions">
              <button
                type="button"
                className="contra-filter-clear"
                onClick={
                  clearContraListFilters
                }
              >
                Clear
              </button>

              <button
                type="button"
                className="contra-filter-apply"
                onClick={
                  applyContraListFilters
                }
              >
                <SlidersHorizontal size={15} />
                Apply Filter
              </button>
            </div>
          </div>
        )}

        <div className="contra-table-card">
          <div className="contra-table-scroll">
            <table className="contra-premium-table">
              <thead>
                <tr>
                  <th className="contra-sr-column">
                    SrNo
                  </th>

                  <th>Tran VNo.</th>
                  <th>Date</th>
                  <th>Transaction Type</th>

                  <th className="contra-amount-column">
                    Amount
                  </th>

                  <th>Narration</th>
                  <th>Status</th>

                  <th className="contra-actions-column">
                    Actions
                  </th>
                </tr>
              </thead>

              <tbody>
                {contraListLoading ? (
                  <tr>
                    <td
                      colSpan={8}
                      className="contra-empty-cell"
                    >
                      <strong>
                        <span className="erp-loading-bar erp-loading-bar--inline" aria-hidden="true" /> Loading Contra transactions...
                      </strong>

                      <span>
                        Please wait while the records are loaded.
                      </span>
                    </td>
                  </tr>
                ) : paginatedContraList.length ===
                  0 ? (
                  <tr>
                    <td
                      colSpan="8"
                      className="contra-empty-cell"
                    >
                      <strong>
                        No Contra transactions found
                      </strong>

                      <span>
                        {contraListSearch ||
                          contraActiveFilterCount > 0
                          ? "Try changing or clearing the filters."
                          : "Click New Transaction to add a bank deposit or withdrawal."}
                      </span>
                    </td>
                  </tr>
                ) : (
                  paginatedContraList.map(
                    (transaction, index) => {
                      const transactionType =
                        String(
                          transaction.transactionType ||
                          transaction.type ||
                          "-"
                        ).trim();

                      const normalizedType =
                        transactionType.toLowerCase();

                      const isDeposit =
                        normalizedType.includes(
                          "deposit"
                        ) ||
                        normalizedType.includes(
                          "cash to bank"
                        );

                      const isWithdrawal =
                        normalizedType.includes(
                          "withdraw"
                        ) ||
                        normalizedType.includes(
                          "bank to cash"
                        );

                      return (
                        <tr
                          key={
                            transaction.id ||
                            transaction._id ||
                            `${transaction.tranVNo}-${index}`
                          }
                        >
                          <td className="contra-sr-column">
                            {contraListStartRecord +
                              index}
                          </td>

                          <td className="contra-voucher-number">
                            {transaction.tranVNo ||
                              transaction.vNo ||
                              "-"}
                          </td>

                          <td>
                            {transaction.transactionDate ||
                              transaction.vDate ||
                              "-"}
                          </td>

                          <td>
                            <span
                              className={`contra-type-badge ${isDeposit
                                ? "deposit"
                                : isWithdrawal
                                  ? "withdrawal"
                                  : "other"
                                }`}
                            >
                              {transactionType}
                            </span>
                          </td>

                          <td className="contra-amount-column">
                            ₹
                            {Number(
                              transaction.amount || 0
                            ).toLocaleString(
                              "en-IN",
                              {
                                minimumFractionDigits: 2,
                                maximumFractionDigits: 2,
                              }
                            )}
                          </td>

                          <td className="contra-narration">
                            {transaction.narration ||
                              "-"}
                          </td>

                          <td>
                            {statusBadge(voucherStatus(transaction))}
                          </td>

                          <td className="contra-actions-column">
                            <div className="contra-row-actions">
                              <button
                                type="button"
                                className="contra-action-button view"
                                title="View Transaction"
                                onClick={() => {
                                  setIsFormReadOnly(true);
                                  setTransactionFormMode(
                                    (previous) => ({
                                      ...previous,
                                      Contra: true,
                                    })
                                  );

                                  editContra(
                                    transaction
                                  );
                                }}
                              >
                                <Eye size={16} />
                              </button>
{contraPermission.edit && voucherStatus(transaction) !== "Cancelled" && (
                              <button
                                type="button"
                                className="contra-action-button edit"
                                title="Edit Transaction"
                                onClick={() => {
                                  setTransactionFormMode(
                                    (previous) => ({
                                      ...previous,
                                      Contra: true,
                                    })
                                  );

                                  editContra(
                                    transaction
                                  );
                                }}
                              >
                                <Pencil size={16} />
                              </button>
)}
{contraPermission.delete && voucherStatus(transaction) !== "Cancelled" && (
                              <button
                                type="button"
                                className="contra-action-button delete"
                                title="Delete Transaction"
                                disabled={
                                  contraListLoading
                                }
                                onClick={() =>
                                  deleteContra(
                                    transaction._id ||
                                    transaction.id
                                  )
                                }
                              >
                                <Trash2 size={16} />
                              </button>
)}
                            </div>
                          </td>
                        </tr>
                      );
                    }
                  )
                )}
              </tbody>
            </table>
          </div>

          <div className="contra-pagination-footer">
            <div className="contra-pagination-info">
              Showing{" "}
              <strong>
                {contraListStartRecord}
              </strong>{" "}
              to{" "}
              <strong>
                {contraListEndRecord}
              </strong>{" "}
              of{" "}
              <strong>
                {contraListTotalRecords}
              </strong>{" "}
              entries
            </div>

            <div className="contra-pagination-controls">
              <select
                value={
                  contraListRowsPerPage
                }
                disabled={
                  contraListLoading
                }
                onChange={(event) => {
                  const nextLimit =
                    Number(
                      event.target.value
                    );

                  setContraListRowsPerPage(
                    nextLimit
                  );

                  setContraListCurrentPage(
                    1
                  );
                }}
              >
                <option value={10}>
                  10
                </option>

                <option value={20}>
                  20
                </option>

                <option value={50}>
                  50
                </option>

                <option value={100}>
                  100
                </option>
              </select>

              <div className="contra-page-buttons">
                <button
                  type="button"
                  disabled={
                    contraListLoading ||
                    contraListCurrentPage <=
                    1
                  }
                  onClick={() =>
                    setContraListCurrentPage(
                      (previousPage) =>
                        Math.max(
                          previousPage -
                          1,
                          1
                        )
                    )
                  }
                >
                  <ChevronLeft size={16} />
                </button>

                {getContraPaginationPages().map(
                  (pageNumber) => (
                    <button
                      type="button"
                      key={pageNumber}
                      disabled={
                        contraListLoading
                      }
                      className={
                        pageNumber ===
                          contraListCurrentPage
                          ? "active"
                          : ""
                      }
                      onClick={() =>
                        setContraListCurrentPage(
                          pageNumber
                        )
                      }
                    >
                      {pageNumber}
                    </button>
                  )
                )}

                <button
                  type="button"
                  disabled={
                    contraListLoading ||
                    contraListCurrentPage >=
                    contraListTotalPages
                  }
                  onClick={() =>
                    setContraListCurrentPage(
                      (previousPage) =>
                        Math.min(
                          previousPage +
                          1,
                          contraListTotalPages
                        )
                    )
                  }
                >
                  <ChevronRight size={16} />
                </button>
              </div>
            </div>
          </div>
        </div>
      </div>
    );
  };

  // Contra Form
  // const renderContraForm = () => (
  //   <div className="master-section contra-section"><div className="form-header"><h2 className="page-title-large">{editContraId ? 'Edit Bank Deposit/Withdrawal' : 'Add Bank Deposit/Withdrawal'}</h2><button className="close-form-btn" onClick={() => { resetContraForm(); openTransactionList("Contra"); }}>×</button></div>
  //     <div className="form-section"><div className="contra-form"><div className="form-row-3"><div className="form-field"><label>Transaction Date :</label><input type="date" name="transactionDate" value={contraFormData.transactionDate} onChange={handleContraInput} /></div><div className="form-field"><label>Tran VNo. :</label><input type="text" name="tranVNo" value={contraFormData.tranVNo} onChange={handleContraInput} placeholder="Enter number" /></div><div className="form-field"><label>Transaction Type :</label><select name="transactionType" value={contraFormData.transactionType} onChange={handleContraInput}><option value="CASH DEPOSIT">CASH DEPOSIT</option><option value="CASH WITHDRAWAL">CASH WITHDRAWAL</option><option value="CHEQUE DEPOSIT">CHEQUE DEPOSIT</option><option value="CHEQUE WITHDRAWAL">CHEQUE WITHDRAWAL</option><option value="TRANSFER">TRANSFER</option></select></div></div>
  //       <div className="form-row-3"><div className="form-field"><label>Amount :</label><input type="number" name="amount" value={contraFormData.amount} onChange={handleContraInput} step="0.01" placeholder="Enter amount" /></div><div className="form-field"><label>Narration :</label><input type="text" name="narration" value={contraFormData.narration} onChange={handleContraInput} placeholder="Enter narration" /></div><div className="form-field"></div></div></div></div>
  //     <div className="form-actions"><button className="btn-save" onClick={saveContra}>{editContraId ? 'Update' : 'Save'}</button><button className="btn-cancel" onClick={() => { resetContraForm(); openTransactionList("Contra"); }}>Cancel</button></div>
  //   </div>
  // );
  // =========================================================
  // CONTRA FORM — RECEIPT STYLE UI
  // =========================================================

  const renderContraForm = () => (
    <div className="contra-billing-page voucher-design voucher-contra" data-erp-editable-form="contra">
      <div className="contra-billing-card">

        {/* ================= TOP HEADER ================= */}

        <header className="voucher-form-header">
          <div className="voucher-breadcrumb">Transactions <span>/</span> Contra Voucher</div>
          <div className="voucher-title-row"><h2>Contra Voucher</h2><span className="voucher-new-badge">{isFormReadOnly ? "View Voucher" : editContraId ? "Edit Voucher" : "New Voucher"}</span></div>
          <div className="contra-header-actions">
            <button type="button" className="contra-save-header-btn" onClick={() => runTransactionSave(saveContra)} disabled={transactionSaveBusy}>
              <Save size={14} /> {editContraId ? "Update" : "Save"}
            </button>
            <button type="button" className="erp-form-cancel-button" aria-label="Cancel Contra form" disabled={transactionSaveBusy} onClick={() => requestTransactionFormExit(() => {
              resetContraForm();
              openTransactionList("Contra");
            })}><X size={14} /> Cancel</button>
          </div>
          <p>Record cash deposits, withdrawals and bank transfers.</p>
        </header>

        {/* ================= CONTRA INFORMATION ================= */}

        <div className="voucher-contra-body">
        <section className="contra-entry-section">
          <div className="contra-section-heading">
            <div className="contra-heading-left">
              <span className="contra-section-dot" />

              <h3>Voucher Header</h3>
            </div>

            <div className="contra-header-meta">
              <span>
                Voucher No:
                <strong>
                  {contraFormData.tranVNo || "-"}
                </strong>
              </span>

              <span>
                Transaction:
                <strong>
                  {contraFormData.transactionType || "-"}
                </strong>
              </span>
            </div>
          </div>

          <div className="contra-header-grid">

            <div className="contra-field">
              <label>
                Transaction Date <span>*</span>
              </label>

              <input
                type="date"
                name="transactionDate"
                value={contraFormData.transactionDate || ""}
                onChange={handleContraInput}
              />
            </div>

            <div className="contra-field">
              <label>
                Voucher No. <span>*</span>
              </label>

              <input
                type="text"
                inputMode="numeric"
                name="tranVNo"
                value={
                  contraFormData.tranVNo || ""
                }
                readOnly={
                  autoVoucherNo === true ||
                  Boolean(editContraId)
                }
                placeholder={
                  autoVoucherNo === true
                    ? "Auto generated"
                    : "Enter number"
                }
                onChange={(event) => {
                  if (
                    autoVoucherNo === true ||
                    editContraId
                  ) {
                    return;
                  }

                  setContraFormData(
                    (previous) => ({
                      ...previous,
                      tranVNo:
                        cleanVoucherNumber(
                          event.target.value
                        ),
                    })
                  );
                }}
              />
            </div>

            <div className="contra-field">
              <label>
                Transaction Type <span>*</span>
              </label>

              <div className="voucher-type-options" role="radiogroup" aria-label="Transaction Type">
                <label className="voucher-type-option">
                  <input type="radio" name="transactionType" value="CASH DEPOSIT"
                    checked={contraFormData.transactionType === "CASH DEPOSIT"}
                    onChange={handleContraInput} />
                  <span>Cash Deposit</span>
                </label>
                <label className="voucher-type-option">
                  <input type="radio" name="transactionType" value="CASH WITHDRAWAL"
                    checked={contraFormData.transactionType === "CASH WITHDRAWAL"}
                    onChange={handleContraInput} />
                  <span>Cash Withdrawal</span>
                </label>
                <label className="voucher-type-option">
                  <input type="radio" name="transactionType" value="BANK TRANSFER"
                    checked={contraFormData.transactionType === "BANK TRANSFER"}
                    onChange={handleContraInput} />
                  <span>Bank Transfer</span>
                </label>
              </div>
            </div>

            <div className="contra-field">
              <label>
                Amount <span>*</span>
              </label>

              <div className="contra-amount-wrap">
                <span>₹</span>

                <input
                  type="number"
                  name="amount"
                  value={contraFormData.amount || ""}
                  onChange={handleContraInput}
                  min="0"
                  step="0.01"
                  placeholder="0.00"
                />
              </div>
            </div>

            {[["credit", "From Account", "from"], ["debit", "To Account", "to"]].map(([side, label, direction]) => (
              <div className="contra-field contra-account-field" key={side}>
                <label>{label} <span>*</span></label>
                <PaymentAccountSelect
                  endpoint="/transaction/contra/accounts"
                  purpose={contraPurposes(contraFormData.transactionType)[direction]}
                  name={`${side}Account`}
                  label={label}
                  placeholder="Search cash/bank"
                  code={contraFormData[`${side}AccountCode`]}
                  accountName={contraFormData[`${side}AccountName`]}
                  onSelect={(account) => setContraFormData((previous) => ({
                    ...previous,
                    [`${side}AccountCode`]: account?.accountCode || "",
                    [`${side}AccountName`]: account?.accountName || "",
                  }))}
                />
              </div>
            ))}

            <div className="contra-field contra-narration-field">
              <label>Narration</label>

              <input
                type="text"
                name="narration"
                value={contraFormData.narration || ""}
                onChange={handleContraInput}
                placeholder="Enter narration"
              />
            </div>
          </div>
        </section>

        {/* ================= CONTRA SUMMARY ================= */}

        <section className="contra-summary-section">
          <div className="contra-summary-heading">
            <div className="contra-heading-left">
              <span className="contra-section-dot" />

              <h3>Voucher Summary</h3>
            </div>

            <span
              className={`contra-type-status ${contraFormData.transactionType ===
                "CASH WITHDRAWAL"
                ? "withdrawal"
                : "deposit"
                }`}
            >
              {contraFormData.transactionType ===
                "CASH WITHDRAWAL"
                ? "Cash Out"
                : "Cash In"}
            </span>
          </div>

          <div className="contra-summary-grid">
            <div className="contra-summary-card">
              <span>Voucher Number</span>

              <strong>
                {contraFormData.tranVNo || "-"}
              </strong>
            </div>

            <div className="contra-summary-card">
              <span>Transaction Date</span>

              <strong>
                {contraFormData.transactionDate || "-"}
              </strong>
            </div>

            <div className="contra-summary-card">
              <span>Transaction Type</span>

              <strong>
                {contraFormData.transactionType || "-"}
              </strong>
            </div>

            <div
              className={`contra-summary-card amount ${contraFormData.transactionType ===
                "CASH WITHDRAWAL"
                ? "withdrawal"
                : "deposit"
                }`}
            >
              <span>Transfer amount</span>

              <strong>
                ₹
                {Number(
                  contraFormData.amount || 0
                ).toLocaleString("en-IN", {
                  minimumFractionDigits: 2,
                  maximumFractionDigits: 2
                })}
              </strong>
            </div>
          </div>
        </section>
        </div>

      </div>
    </div>
  );
  /* =========================================================
     COLLECTION VOUCHER FILTERING AND PAGINATION
     ========================================================= */
  /* =========================================================
     COLLECTION VOUCHER LIST
  
     Backend already performs:
     - search
     - filtering
     - pagination
     ========================================================= */

  const collectionVoucherRows =
    Array.isArray(
      state.collectionVouchers
    )
      ? state.collectionVouchers
      : [];

  /*
* Collection types used by the filter dropdown.
*/
  const collectionVoucherTypeOptions = [
    "Bill wise",
    "Salesman wise",
    "Area wise",
  ];

  const filteredCollectionVoucherList =
    collectionVoucherRows;

  const paginatedCollectionVoucherList =
    collectionVoucherRows;

  const collectionVoucherActiveFilterCount =
    [
      collectionVoucherAppliedFilters.fromDate,
      collectionVoucherAppliedFilters.toDate,
      collectionVoucherAppliedFilters.collectionType,
      collectionVoucherAppliedFilters.voucherNo,
      collectionVoucherAppliedFilters.minimumAmount,
      collectionVoucherAppliedFilters.status,
    ].filter((value) =>
      String(value || "").trim()
    ).length;


  const collectionVoucherSafePage =
    collectionVoucherCurrentPage;

  const collectionVoucherShowingFrom =
    collectionVoucherStartRecord;

  const collectionVoucherShowingTo =
    collectionVoucherEndRecord;

  const getCollectionVoucherPaginationPages =
    () => {

      const pages = [];

      const startPage =
        Math.max(
          1,
          collectionVoucherCurrentPage - 2
        );

      const endPage =
        Math.min(
          collectionVoucherTotalPages,
          collectionVoucherCurrentPage + 2
        );

      for (
        let pageNumber = startPage;
        pageNumber <= endPage;
        pageNumber++
      ) {
        pages.push(pageNumber);
      }

      return pages;
    };
  // Collection Voucher List
  const renderCollectionVoucherList = () => {
    const today = businessDateIST();
    const activeCollectionRows = collectionVoucherRows.filter((row) => voucherStatus(row) !== "Cancelled");

    const todayVoucherCount =
      activeCollectionRows.filter(
        (voucher) =>
          String(
            voucher.collectionDate ||
            voucher.vDate ||
            ""
          ).slice(0, 10) === today
      ).length;

    const totalCollectionAmount =
      activeCollectionRows.reduce(
        (total, voucher) =>
          total +
          (Number(
            voucher.totalCollectionAmount ??
            voucher.totalAmount ??
            voucher.amount ??
            0
          ) || 0),
        0
      );

    const totalCollectedBills =
      activeCollectionRows.reduce(
        (total, voucher) =>
          total +
          (Number(
            voucher.totalBills ??
            voucher.billCount ??
            0
          ) || 0),
        0
      );

    const averageCollectionAmount =
      activeCollectionRows.length >
        0
        ? totalCollectionAmount /
        activeCollectionRows.length
        : 0;

    return (
      <div className="erp-transaction-list-page collection-voucher-premium-list-page">
        <div className="collection-voucher-premium-heading">
          <div className="collection-voucher-premium-title">
            <h2>Collection Voucher List</h2>

            <p>
              Manage collection vouchers, bill
              collections and received amounts
            </p>
          </div>

          <div className="collection-voucher-heading-actions">
            {collectionVoucherPermission.add && (
            <button
              type="button"
              className="collection-voucher-main-button collection-voucher-add-button"
              onClick={() => {
                resetCollectionVoucherForm();

                openTransactionEntry(
                  "Collection Voucher"
                );
              }}
            >
              <Plus size={16} />
              New Collection Voucher
            </button>
            )}
            {collectionVoucherPermission.export && exportButtons("Collection", "/transaction/collection-voucher/list", { search: collectionVoucherSearchDebounced, ...collectionVoucherAppliedFilters },
              "collection-voucher-main-button collection-voucher-excel-button", "collection-voucher-main-button collection-voucher-pdf-button", 16)}

            <button
              type="button"
              className="collection-voucher-main-button"
              onClick={() => window.print()}
            >
              <Printer size={16} />
              Print List
            </button>
          </div>
        </div>

        <div className="collection-voucher-summary-grid">
          <div className="collection-voucher-summary-card">
            <div className="collection-voucher-summary-icon blue">
              <CalendarDays size={20} />
            </div>

            <div className="collection-voucher-summary-content">
              <span>Today's Collections</span>
              <strong>{todayVoucherCount}</strong>

              <small>
                {new Date().toLocaleDateString(
                  "en-GB"
                )}
              </small>
            </div>
          </div>

          <div className="collection-voucher-summary-card">
            <div className="collection-voucher-summary-icon violet">
              <ReceiptText size={20} />
            </div>

            <div className="collection-voucher-summary-content">
              <span>Total Vouchers</span>

              <strong>
                {collectionVoucherRows.length}
              </strong>

              <small>All records</small>
            </div>
          </div>

          <div className="collection-voucher-summary-card">
            <div className="collection-voucher-summary-icon green">
              <Wallet size={20} />
            </div>

            <div className="collection-voucher-summary-content">
              <span>Total Collection</span>

              <strong>
                ₹
                {totalCollectionAmount.toLocaleString(
                  "en-IN",
                  {
                    minimumFractionDigits: 2,
                    maximumFractionDigits: 2,
                  }
                )}
              </strong>

              <small>Filtered records</small>
            </div>
          </div>

          <div className="collection-voucher-summary-card">
            <div className="collection-voucher-summary-icon orange">
              <BookOpen size={20} />
            </div>

            <div className="collection-voucher-summary-content">
              <span>Total Bills</span>

              <strong>
                {totalCollectedBills}
              </strong>

              <small>Collected bills</small>
            </div>
          </div>

          <div className="collection-voucher-summary-card">
            <div className="collection-voucher-summary-icon cyan">
              <CircleCheck size={20} />
            </div>

            <div className="collection-voucher-summary-content">
              <span>Average Collection</span>

              <strong>
                ₹
                {averageCollectionAmount.toLocaleString(
                  "en-IN",
                  {
                    minimumFractionDigits: 2,
                    maximumFractionDigits: 2,
                  }
                )}
              </strong>

              <small>Per voucher</small>
            </div>
          </div>
        </div>

        <div className="collection-voucher-list-toolbar">
          <div className="collection-voucher-search-box">
            <Search size={16} />

            <input
              type="text"
              value={
                collectionVoucherSearch
              }
              placeholder="Search voucher, type, party or amount"
              onChange={(event) => {
                setCollectionVoucherSearch(
                  event.target.value
                );

                setCollectionVoucherCurrentPage(
                  1
                );
              }}
            />

            {collectionVoucherSearch && (
              <button
                type="button"
                className="collection-voucher-clear-search"
                onClick={() =>
                  setCollectionVoucherSearch("")
                }
              >
                ×
              </button>
            )}
          </div>

          <button
            type="button"
            className={`collection-voucher-filter-toggle ${collectionVoucherFiltersVisible
              ? "active"
              : collectionVoucherActiveFilterCount > 0
                ? "has-active-filters"
                : ""
              }`}
            aria-expanded={collectionVoucherFiltersVisible}
            onClick={() =>
              setCollectionVoucherFiltersVisible(
                (previous) => !previous
              )
            }
          >
            <SlidersHorizontal size={16} />
            Apply Filter

            {collectionVoucherActiveFilterCount >
              0 && (
                <span className="collection-voucher-filter-count">
                  {
                    collectionVoucherActiveFilterCount
                  }
                </span>
              )}

            <ChevronDown
              size={15}
              className={
                collectionVoucherFiltersVisible
                  ? "collection-voucher-filter-chevron open"
                  : "collection-voucher-filter-chevron"
              }
            />
          </button>
        </div>

        {collectionVoucherFiltersVisible && (
          <div className="collection-voucher-filter-panel">
            <div className="collection-voucher-filter-field">
              <label>From Date</label>

              <input
                type="date"
                value={
                  collectionVoucherDraftFilters
                    .fromDate
                }
                onChange={(event) =>
                  handleCollectionVoucherFilterChange(
                    "fromDate",
                    event.target.value
                  )
                }
              />
            </div>

            <div className="collection-voucher-filter-field">
              <label>To Date</label>

              <input
                type="date"
                value={
                  collectionVoucherDraftFilters
                    .toDate
                }
                onChange={(event) =>
                  handleCollectionVoucherFilterChange(
                    "toDate",
                    event.target.value
                  )
                }
              />
            </div>

            <div className="collection-voucher-filter-field">
              <label>Collection Type</label>

              <select
                value={
                  collectionVoucherDraftFilters
                    .collectionType
                }
                onChange={(event) =>
                  handleCollectionVoucherFilterChange(
                    "collectionType",
                    event.target.value
                  )
                }
              >
                <option value="">
                  All Collection Types
                </option>

                {collectionVoucherTypeOptions.map(
                  (type) => (
                    <option
                      key={type}
                      value={type}
                    >
                      {type}
                    </option>
                  )
                )}
              </select>
            </div>

            <div className="collection-voucher-filter-field">
              <label>Voucher No</label>

              <input
                type="text"
                value={
                  collectionVoucherDraftFilters
                    .voucherNo
                }
                placeholder="Enter voucher no"
                onChange={(event) =>
                  handleCollectionVoucherFilterChange(
                    "voucherNo",
                    event.target.value
                  )
                }
              />
            </div>

            <div className="collection-voucher-filter-field">
              <label>Minimum Amount</label>

              <input
                type="number"
                min="0"
                value={
                  collectionVoucherDraftFilters
                    .minimumAmount
                }
                placeholder="Minimum amount"
                onChange={(event) =>
                  handleCollectionVoucherFilterChange(
                    "minimumAmount",
                    event.target.value
                  )
                }
                onKeyDown={(event) => {
                  if (event.key === "Enter") {
                    event.preventDefault();
                    applyCollectionVoucherFilters();
                  }
                }}
              />
            </div>

            {statusFilter("collection-voucher-filter-field", collectionVoucherDraftFilters.status, handleCollectionVoucherFilterChange)}

            <div className="collection-voucher-filter-actions">
              <button
                type="button"
                className="collection-voucher-filter-clear"
                onClick={
                  clearCollectionVoucherFilters
                }
              >
                Clear
              </button>

              <button
                type="button"
                className="collection-voucher-filter-apply"
                onClick={
                  applyCollectionVoucherFilters
                }
              >
                <SlidersHorizontal size={15} />
                Apply Filter
              </button>
            </div>
          </div>
        )}

        <div className="collection-voucher-table-card">
          <div className="collection-voucher-table-scroll">
            <table className="collection-voucher-premium-table">
              <thead>
                <tr>
                  <th className="collection-voucher-sr-column">
                    SrNo
                  </th>

                  <th>Col VNo.</th>
                  <th>Collection Date</th>
                  <th>Collection Type</th>

                  <th className="collection-voucher-amount-column">
                    Total Amount
                  </th>

                  <th className="collection-voucher-bills-column">
                    Total Bills
                  </th>

                  <th>Status</th>

                  <th className="collection-voucher-actions-column">
                    Actions
                  </th>
                </tr>
              </thead>

              <tbody>

                {collectionVoucherListLoading ? (

                  <tr>

                    <td
                      colSpan={9}
                      className="collection-voucher-empty-cell"
                    >

                      <strong>

                        <span className="erp-loading-bar erp-loading-bar--inline" aria-hidden="true" /> Loading Collection Vouchers...

                      </strong>

                    </td>

                  </tr>

                )

                  : paginatedCollectionVoucherList.length === 0 ? (
                    <tr>
                      <td
                        colSpan="8"
                        className="collection-voucher-empty-cell"
                      >
                        <strong>
                          No collection vouchers
                          found
                        </strong>

                        <span>
                          {collectionVoucherSearch ||
                            collectionVoucherActiveFilterCount >
                            0
                            ? "Try changing or clearing the filters."
                            : "Click New Collection Voucher to create an entry."}
                        </span>
                      </td>
                    </tr>
                  ) : (
                    paginatedCollectionVoucherList.map(
                      (voucher, index) => {
                        const totalAmount =
                          Number(
                            voucher.totalCollectionAmount ??
                            voucher.totalAmount ??
                            voucher.amount ??
                            0
                          ) || 0;

                        const totalBills =
                          Number(
                            voucher.totalBills ??
                            voucher.billCount ??
                            0
                          ) || 0;

                        return (
                          <tr
                            key={
                              voucher.id ||
                              voucher._id ||
                              `${voucher.colVNo}-${index}`
                            }
                          >
                            <td className="collection-voucher-sr-column">
                              {collectionVoucherStartRecord +
                                index}
                            </td>

                            <td className="collection-voucher-number">
                              {voucher.colVNo ||
                                voucher.collectionVNo ||
                                voucher.vNo ||
                                "-"}
                            </td>

                            <td>
                              {voucher.collectionDate ||
                                voucher.vDate ||
                                "-"}
                            </td>

                            <td>
                              <span className="collection-voucher-type-badge">
                                {voucher.collectionType ||
                                  voucher.type ||
                                  "-"}
                              </span>
                            </td>

                            <td className="collection-voucher-amount-column">
                              ₹
                              {totalAmount.toLocaleString(
                                "en-IN",
                                {
                                  minimumFractionDigits: 2,
                                  maximumFractionDigits: 2,
                                }
                              )}
                            </td>

                            <td className="collection-voucher-bills-column">
                              {totalBills}
                            </td>

                            <td>
                              {statusBadge(collectionStatus(voucher))}
                            </td>

                            <td className="collection-voucher-actions-column">
                              <div className="collection-voucher-row-actions">
                                <button
                                  type="button"
                                  className="collection-voucher-action-button view"
                                  title="View Collection Voucher"
                                  onClick={() => {
                                    setIsFormReadOnly(true);
                                    setTransactionFormMode(
                                      (previous) => ({
                                        ...previous,
                                        ["Collection Voucher"]:
                                          true,
                                      })
                                    );

                                    editCollectionVoucher(
                                      voucher
                                    );
                                  }}
                                >
                                  <Eye size={16} />
                                </button>
{collectionVoucherPermission.edit && voucherStatus(voucher) !== "Cancelled" && (
                                <button
                                  type="button"
                                  className="collection-voucher-action-button edit"
                                  title="Edit Collection Voucher"
                                  onClick={() => {
                                    setTransactionFormMode(
                                      (previous) => ({
                                        ...previous,
                                        ["Collection Voucher"]:
                                          true,
                                      })
                                    );

                                    editCollectionVoucher(
                                      voucher
                                    );
                                  }}
                                >
                                  <Pencil size={16} />
                                </button>
)}
{collectionVoucherPermission.delete && voucherStatus(voucher) !== "Cancelled" && (
                                <button
                                  type="button"
                                  className="collection-voucher-action-button delete"
                                  title="Delete Collection Voucher"
                                  onClick={() =>
                                    deleteCollectionVoucher(
                                      voucher.id ||
                                      voucher._id
                                    )
                                  }
                                >
                                  <Trash2 size={16} />
                                </button>
)}
                              </div>
                            </td>
                          </tr>
                        );
                      }
                    )
                  )}
              </tbody>
            </table>
          </div>

          <div className="collection-voucher-pagination-footer">
            <div className="collection-voucher-pagination-info">
              Showing{" "}
              <strong>
                {collectionVoucherStartRecord}
              </strong>{" "}
              to{" "}
              <strong>
                {collectionVoucherEndRecord}
              </strong>{" "}
              of{" "}
              <strong>
                {collectionVoucherTotalRecords}
              </strong>{" "}
              entries
            </div>

            <div className="collection-voucher-pagination-controls">
              <select
                value={
                  collectionVoucherRowsPerPage
                }
                disabled={
                  collectionVoucherListLoading
                }
                onChange={(event) => {
                  const nextLimit =
                    Number(
                      event.target.value
                    );

                  setCollectionVoucherRowsPerPage(
                    nextLimit
                  );

                  setCollectionVoucherCurrentPage(
                    1
                  );
                }}
              >
                <option value={10}>
                  10
                </option>

                <option value={20}>
                  20
                </option>

                <option value={50}>
                  50
                </option>

                <option value={100}>
                  100
                </option>
              </select>

              <div className="collection-voucher-page-buttons">
                <button
                  type="button"
                  disabled={
                    collectionVoucherListLoading ||
                    collectionVoucherCurrentPage <=
                    1
                  }
                  onClick={() =>
                    setCollectionVoucherCurrentPage(
                      (previousPage) =>
                        Math.max(
                          previousPage -
                          1,
                          1
                        )
                    )
                  }
                >
                  <ChevronLeft size={16} />
                </button>

                {getCollectionVoucherPaginationPages().map(
                  (pageNumber) => (
                    <button
                      type="button"
                      key={pageNumber}
                      disabled={
                        collectionVoucherListLoading
                      }
                      className={
                        pageNumber ===
                          collectionVoucherCurrentPage
                          ? "active"
                          : ""
                      }
                      onClick={() =>
                        setCollectionVoucherCurrentPage(
                          pageNumber
                        )
                      }
                    >
                      {pageNumber}
                    </button>
                  )
                )}

                <button
                  type="button"
                  disabled={
                    collectionVoucherListLoading ||
                    collectionVoucherCurrentPage >=
                    collectionVoucherTotalPages
                  }
                  onClick={() =>
                    setCollectionVoucherCurrentPage(
                      (previousPage) =>
                        Math.min(
                          previousPage +
                          1,
                          collectionVoucherTotalPages
                        )
                    )
                  }
                >
                  <ChevronRight size={16} />
                </button>
              </div>
            </div>
          </div>
        </div>
      </div>
    );
  };
  const renderCollectionReceiptModalForm = () => (
    <div className="collection-receipt-small-form">
      <h3 className="section-header">Receipt Information</h3>

      <div className="collection-receipt-grid-6">
        <div className="labeled-input">
          <label>Receipt Date</label>
          <input
            type="date"
            name="receiptDate"
            value={receiptFormData.receiptDate}
            onChange={handleReceiptInput}
          />
        </div>

        <div className="labeled-input">
          <label>RNo</label>
          <input
            type="text"
            inputMode="numeric"
            name="rno"
            value={
              receiptFormData.rno || ""
            }
            readOnly={
              autoVoucherNo === true ||
              Boolean(editReceiptId)
            }
            placeholder={
              autoVoucherNo === true
                ? "Auto generated"
                : "Enter receipt number"
            }
            onChange={(event) => {
              if (
                autoVoucherNo === true ||
                editReceiptId
              ) {
                return;
              }

              setReceiptFormData(
                (previous) => ({
                  ...previous,
                  rno: cleanVoucherNumber(
                    event.target.value
                  ),
                })
              );
            }}
          />
        </div>

        <div className="labeled-input">
          <label>Bill Series</label>
          <input
            type="text"
            name="billSeries"
            value={receiptFormData.billSeries}
            readOnly
          />
        </div>

        <div className="labeled-input">
          <label>Bill No</label>
          <input
            type="text"
            name="billNo"
            value={receiptFormData.billNo}
            readOnly
          />
        </div>

        <div className="labeled-input">
          <label>Party Name</label>
          <input
            type="text"
            name="partyName"
            value={receiptFormData.partyName}
            readOnly
          />
        </div>

        <div className="labeled-input">
          <label>Salesman</label>
          <select
            name="salesman"
            value={receiptFormData.salesman}
            disabled={receiptFormData.receiptSource === "SETTLE_LOAD"}
            onChange={handleReceiptInput}
          >
            <option value="">Select Salesman</option>
            {receiptFormData.salesman && !collectionLookups.salesmen.some((s) =>
              String(s.name || s.salesmanName || s.code || "").trim().toLowerCase() ===
              String(receiptFormData.salesman).trim().toLowerCase()
            ) && (
              <option value={receiptFormData.salesman}>
                {receiptFormData.salesman}
              </option>
            )}
            {collectionLookups.salesmen.map((s, i) => (
              <option key={i} value={s.name || s.salesmanName || s.code}>
                {s.name || s.salesmanName || s.code}
              </option>
            ))}
          </select>
        </div>

        <div className="labeled-input">
          <label>Bank/Cash</label>
          <select
            name="bankCash"
            value={receiptFormData.bankCash}
            onChange={handleReceiptInput}
          >
            <option value="">Select</option>
            <option value="Cash">Cash</option>
            {bankCashAccounts.map((acc, i) => (
              <option key={i} value={getBankAccountName(acc)}>
                {getBankAccountName(acc)}
              </option>
            ))}
          </select>
        </div>

        {receiptFormData.bankCash && receiptFormData.bankCash !== "Cash" && <div className="labeled-input">
          <label>Payment Mode</label>
          <select name="receiptMode" value={receiptFormData.receiptMode || ""} onChange={handleReceiptInput}>
            <option value="">Select Payment Mode</option>
            {["Cheque", "UPI", "NEFT", "RTGS", "IMPS", "Bank Transfer", "Debit/Credit Card", "Other"].map((mode) => (
              <option key={mode} value={mode}>{mode}</option>
            ))}
          </select>
        </div>}

        {receiptFormData.bankCash && receiptFormData.receiptMode && !/^(cash|cheque)$/i.test(receiptFormData.receiptMode) && <div className="labeled-input">
          <label>Transaction Reference</label>
          <input
            type="text"
            name="transactionNo"
            maxLength={60}
            autoComplete="off"
            value={receiptFormData.transactionNo || ""}
            onChange={handleReceiptInput}
            placeholder={/card/i.test(receiptFormData.receiptMode) ? "Approval / slip no (never the card number)" : "UTR / transaction no"}
          />
        </div>}

        <div className="labeled-input">
          <label>Receipt Amount</label>
          <input
            type="number"
            min="0"
            step="0.01"
            name="receiptAmount"
            value={receiptFormData.receiptAmount}
            onChange={(event) => handleCollectionReceiptAmount(event.target.value)}
          />
        </div>

        <div className="labeled-input">
          <label>Discount</label>
          <input
            type="number"
            min="0"
            step="0.01"
            name="collectionReceiptDiscount"
            value={receiptItems[0]?.discAmount || ""}
            onChange={(event) => handleCollectionReceiptDiscount(event.target.value)}
          />
        </div>

        <div className="labeled-input">
          <label>Cheque No</label>
          <input
            type="text"
            name="chequeNo"
            value={receiptFormData.chequeNo}
            onChange={handleReceiptInput}
            disabled={receiptFormData.receiptMode !== "Cheque"}
          />
        </div>

        <div className="labeled-input">
          <label>Cheque Date</label>
          <input
            type="date"
            name="chequeDate"
            value={receiptFormData.chequeDate}
            onChange={handleReceiptInput}
            disabled={receiptFormData.receiptMode !== "Cheque"}
          />
        </div>
        <div className="labeled-input">
          <label>Drawer Bank</label>
          <select
            name="drawerBank"
            value={receiptFormData.drawerBank}
            onChange={handleReceiptInput}
            disabled={receiptFormData.receiptMode !== "Cheque"}
          >
            <option value="">Select Customer Bank</option>
            {filteredCustomerBanks.map((bank, i) => (
              <option key={i} value={getCustomerBankName(bank)}>
                {getCustomerBankName(bank)}
              </option>
            ))}
          </select>
        </div>

        <div className="labeled-input">
          <label>MICR</label>
          <input
            type="text"
            name="micr"
            value={receiptFormData.micr}
            onChange={handleReceiptInput}
          />
        </div>
      </div>

      <div className="collection-receipt-actions">
        <button type="button" className="btn-save" onClick={() => runTransactionSave(saveReceipt)} disabled={transactionSaveBusy}>
          {transactionSaveBusy ? "Saving..." : "Save Receipt"}
        </button>

        <button
          className="btn-cancel"
          onClick={() => {
            setShowCollectionReceiptModal(false);
            setCollectionReceiptBillId(null);
          }}
        >
          Cancel
        </button>
      </div>
    </div>
  );
  // Collection Voucher Form
  // Collection Voucher Form
  const renderCollectionVoucherForm = () => {
    const selectedBills = billItems.filter((item) => item.selected);

    const formatAmt = (v) =>
      Number(v || 0).toLocaleString("en-IN", {
        minimumFractionDigits: 2,
        maximumFractionDigits: 2
      });

    const allBillsSelected = billItems.length > 0 && billItems.every((item) => item.selected);
    const collectionWithoutReceipt = selectedBills.filter((item) => !item.receiptMode).reduce((sum, item) => sum + (Number(item.collectionAmt) || 0), 0);
    const onlineCollection = Math.max(totalCollectionAmount - totalCashCollection - totalChequeCollection - collectionWithoutReceipt, 0);

    return (
      <>
        <div className="master-section collection-voucher-section voucher-design voucher-collection" data-erp-editable-form="collection-voucher">
          <header className="voucher-form-header">
          <div className="voucher-breadcrumb">Transactions <span>/</span> Collection Voucher</div>
          <div className="voucher-title-row"><h2>Collection Voucher</h2><span className="voucher-new-badge">{isFormReadOnly ? "View" : editCollectionVoucherId ? "Edit" : "New"}</span></div>
          <div className="voucher-footer-actions">
            <button
              type="button" className="voucher-primary-button"
              onClick={() => runTransactionSave(saveCollectionVoucher)}
              disabled={transactionSaveBusy}
            >
              <Save size={14} /> {editCollectionVoucherId ? "Update" : "Save"}
            </button>
            <button
              type="button" className="voucher-secondary-button erp-form-cancel-button"
              disabled={transactionSaveBusy}
              onClick={() => requestTransactionFormExit(() => {
                resetCollectionVoucherForm();
                openTransactionList("Collection Voucher");
              })}
            >
              <X size={14} /> Cancel
            </button>
          </div>
        </header>
          <div className="collection-voucher-card">
            {!isFormReadOnly && selectedBills.some((item) => !item.receiptId) && (
              <p className="collection-pending-notice" role="status">
                {selectedBills.filter((item) => !item.receiptId).length} of {selectedBills.length} selected bill(s) have no receipt. The voucher can be saved, but it stays Pending until each bill has its receipt. Click a bill's Collection amount to enter its receipt.
              </p>
            )}
            <section className="voucher-collection-details"><h3>Collection details</h3>
            <div className="collection-voucher-header-grid">
              <div className="collection-field">
                <label>Collection Date <span>*</span></label>
                <input
                  type="date"
                  name="collectionDate"
                  value={collectionVoucherFormData.collectionDate}
                  onChange={handleCollectionVoucherInput}
                />
              </div>
              <div className="collection-field">
                <label>Voucher No. <span>*</span></label>

                <input
                  type="text"
                  inputMode="numeric"
                  name="colVNo"
                  value={
                    collectionVoucherFormData.colVNo ||
                    ""
                  }
                  readOnly={
                    autoVoucherNo === true ||
                    Boolean(editCollectionVoucherId)
                  }
                  placeholder={
                    autoVoucherNo === true
                      ? "Auto generated"
                      : "Enter voucher number"
                  }
                  onChange={(event) => {
                    if (
                      autoVoucherNo === true ||
                      editCollectionVoucherId
                    ) {
                      return;
                    }

                    const value =
                      event.target.value.replace(
                        /[^0-9]/g,
                        ""
                      );

                    setCollectionVoucherFormData(
                      (previous) => ({
                        ...previous,
                        colVNo: value,
                      })
                    );
                  }}
                />
              </div>

              <div className="collection-field">
                <label>Collection Type</label>
                <select
                  name="collectionType"
                  value={collectionVoucherFormData.collectionType}
                  onChange={handleCollectionVoucherInput}
                >
                  <option value="Bill wise">Bill wise</option>
                  <option value="Salesman wise">Salesman wise</option>
                  <option value="Area wise">Area wise</option>
                </select>
              </div>

              <div className="collection-field collection-narr-field">
                <label>Narration</label>
                <div className="collection-narr-row">
                  <input
                    type="text"
                    name="narration"
                    value={collectionVoucherFormData.narration}
                    onChange={handleCollectionVoucherInput}
                    placeholder="Enter narration"
                  />

                  
                </div>
              </div>
            </div>
          </section>
          <section className="voucher-collection-bills">
            <div className="voucher-bills-heading"><h3>Selected bills <small>{selectedBills.length} bills selected</small></h3><button
                    type="button"
                    className="collection-select-btn"
                    disabled={collectionBillsLoading}
                    onClick={() =>
                      openSelectionModal(collectionVoucherFormData.collectionType)
                    }
                  >
                    {collectionBillsLoading ? "Loading bills..." : `+ Select ${
                      collectionVoucherFormData.collectionType === "Bill wise"
                        ? "Bills"
                        : collectionVoucherFormData.collectionType === "Salesman wise"
                          ? "Salesmen"
                          : "Areas"
                    }`}
                  </button></div>

            <div className="receipt-grid-wrap collection-grid-wrap">
              <table className="receipt-entry-table collection-voucher-table">
                <thead>
                  <tr>
                    <th style={{ width: '40px' }}>
                      <input
                        type="checkbox"
                        checked={allBillsSelected}
                        onChange={(e) => {
                          const checked = e.target.checked;
                          setBillItems(prev =>
                            prev.map(item => ({
                              ...item,
                              selected: checked,
                              collectionAmt: checked ? collectionAmountOf(item) : 0
                            }))
                          );
                        }}
                      />
                    </th>
                    <th>Bill / Date</th>
                    <th>Party / Code</th>
                    <th style={{ textAlign: 'right' }}>Bill Amt (₹)</th>
                    <th style={{ textAlign: 'right' }}>Collected (₹)</th>
                    <th style={{ textAlign: 'right' }}>Balance (₹)</th>
                    <th>Collection (₹)</th>
                    <th>Discount (₹)</th>
                    <th>Receipt</th>
                  </tr>
                </thead>

                <tbody>
                  {billItems.length === 0 ? (
                    <tr>
                      <td colSpan="9" className="receipt-empty-row">
                        Select bills, salesmen or areas to load outstanding bills
                      </td>
                    </tr>
                  ) : (
                    billItems.map((item) => (
                      <tr key={item.id} className={item.selected ? "voucher-selected-row" : ""}>
                        <td>
                          <input
                            type="checkbox"
                            checked={!!item.selected}
                            onChange={() => {
                              const newSelected = !item.selected;
                              setBillItems(prev =>
                                prev.map(bill =>
                                  bill.id === item.id
                                    ? { ...bill, selected: newSelected, collectionAmt: newSelected ? collectionAmountOf(bill) : 0 }
                                    : bill
                                )
                              );
                            }}
                          />
                        </td>

                        <td><strong>{item.billSeries || "-"} / {item.billNo || "-"}</strong><small>{item.billDate || "-"}</small></td>
                        <td><strong>{item.partyName || "-"}</strong><small>{item.partyCode || "-"}</small></td>
                        <td style={{ textAlign: 'right' }}>₹{formatAmt(item.billAmt)}</td>
                        <td style={{ textAlign: 'right' }}>₹{formatAmt(item.oldCollection)}</td>
                        <td style={{ textAlign: 'right' }}>₹{formatAmt(item.balance)}</td>

                        <td>
                          <input
                            type="number"
                            value={item.collectionAmt || ""}
                            readOnly

                            onMouseDown={(e) => e.preventDefault()}
                            onClick={(e) => handleCollectionAmtChange(item, e)}
                            className="collection-amt-input"
                            style={{ width: '100px' }}
                          />
                        </td>

                        <td>
                          <input
                            type="number"
                            className="table-input"
                            aria-label={`Discount for bill ${item.billNo}`}
                            value={item.discount ?? ""}
                            readOnly={Boolean(item.receiptId)}
                            onChange={(e) => {
                              const discount = Math.min(Math.max(Number(e.target.value) || 0, 0), Number(item.balance) || 0);
                              updateBillItem(item.id, "discount", discount);
                              if (item.selected) updateBillItem(item.id, "collectionAmt", collectionAmountOf({ ...item, discount }));
                            }}
                            step="0.01"
                            placeholder="0.00"
                            style={{ width: '80px' }}
                          />
                        </td>

                        <td><div className="voucher-receipt-fields">
                          <input
                            aria-label="Receipt series"
                            type="text"
                            className="table-input"
                            value={item.recSeries || ""}
                            readOnly={Boolean(item.receiptId)}
                            onChange={(e) =>
                              updateBillItem(item.id, "recSeries", e.target.value)
                            }
                            placeholder="Series"
                            style={{ width: '80px' }}
                          />
                          <span>/</span>
                          <input
                            aria-label="Receipt voucher number"
                            type="text"
                            className="table-input"
                            value={item.recVNo || ""}
                            readOnly={Boolean(item.receiptId)}
                            onChange={(e) =>
                              updateBillItem(item.id, "recVNo", e.target.value)
                            }
                            placeholder="VNo"
                            style={{ width: '80px' }}
                          />
                        </div></td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>

            <div className="voucher-collection-bottom"><h3>Collection Summary</h3>

            <div className="collection-bottom-summary">
              <span>
                Total collection <b>₹{formatAmt(totalCollectionAmount)}</b>
              </span>
              <span>
                Cash <b>₹{formatAmt(totalCashCollection)}</b>
              </span>
              <span>
                Cheque <b>₹{formatAmt(totalChequeCollection)}</b>
              </span>
              <span>
                Online <b>₹{formatAmt(onlineCollection)}</b>
              </span>
              <span>
                Without receipt <b>₹{formatAmt(collectionWithoutReceipt)}</b>
              </span>
              <span>
                Selected bills <b>{selectedBills.length}</b>
              </span>
            </div>
            </div>
          </section>
          </div>



        </div>

        {collectionVoucherFormData.collectionType === "Bill wise" && (
          <BillSelectionModal
            isOpen={showBillSelectionModal}
            onClose={closeSelectionModal}
            bills={getCollectionPendingBills()}
            onConfirm={handleBillSelectionConfirm}
          />
        )}

        {collectionVoucherFormData.collectionType === "Salesman wise" && (
          <SalesmanSelectionModal
            isOpen={showSalesmanSelectionModal}
            onClose={closeSelectionModal}
            salesmen={getUniqueSalesmen()}
            onConfirm={handleSalesmanSelectionConfirm}
          />
        )}

        {collectionVoucherFormData.collectionType === "Area wise" && (
          <AreaSelectionModal
            isOpen={showAreaSelectionModal}
            onClose={closeSelectionModal}
            areas={getUniqueAreas()}
            onConfirm={handleAreaSelectionConfirm}
          />
        )}

        {showCollectionReceiptModal && (
          <div className="modal-overlay">
            <div className="collection-receipt-compact-modal">
              <button
                className="modal-close-btn"
                onClick={() => {
                  setShowCollectionReceiptModal(false);
                  setCollectionReceiptBillId(null);
                }}
              >
                ×
              </button>

              {renderCollectionReceiptModalForm()}
            </div>
          </div>
        )}
      </>
    );
  };
  return (
    <>
    <div
      className={`transaction-page ${isFormReadOnly ? "is-form-read-only" : ""} ${activeTransaction === "PDC Docket" && transactionFormMode?.["PDC Docket"] ? "pdc-docket-form-page" : ""}`}
      onClickCapture={(event) => {
        if (isActiveTransactionForm && !isFormReadOnly) {
          const button = event.target.closest("button");
          const descriptor = button && `${button.getAttribute("aria-label") || ""} ${button.title || ""} ${button.textContent || ""}`;
          if (button && /\b(add row|add product|remove|delete|clear all|add cheque|select all)\b/i.test(descriptor)) {
            markTransactionFormDirty();
          }
        }
        if (event.target.closest("button.edit, [class*='action-button'][class*='edit']")) {
          setIsFormReadOnly(false);
          return;
        }
        if (isFormReadOnly) {
          const button = event.target.closest("button");
          if (!button) return;
          const descriptor = `${button.className || ""} ${button.title || ""} ${button.getAttribute("aria-label") || ""} ${button.textContent || ""}`;
          if (/(close|cancel|back)/i.test(descriptor)) {
            setIsFormReadOnly(false);
            return;
          }
          if (!/(close|cancel|back|tab|preview|print)/i.test(descriptor)) {
            event.preventDefault();
            event.stopPropagation();
          }
        }
      }}
      onChangeCapture={() => {
        if (isActiveTransactionForm && !isFormReadOnly) markTransactionFormDirty();
      }}
      onSubmitCapture={(event) => {
        if (isFormReadOnly) {
          event.preventDefault();
          event.stopPropagation();
        }
      }}
    >
      {openingBillsError && activeTransaction === 'Receipt' && <div role="alert" style={{ color: '#b91c1c', padding: 12 }}>{openingBillsError} <button type="button" onClick={loadOpeningBills}>Retry loading opening balances</button></div>}
      {isFormReadOnly && (
        <div className="project-read-only-banner" role="status">
          <Eye size={15} />
          View only — this entry cannot be edited
        </div>
      )}
      {activeTransaction === "Receipt" &&
        (transactionFormMode?.["Receipt"] ? renderReceiptForm() : renderReceiptList())}

      {activeTransaction === "Payment" &&
        (transactionFormMode?.["Payment"] ? renderPaymentForm() : renderPaymentList())}

      {activeTransaction === "Journal Voucher" &&
        (transactionFormMode?.["Journal Voucher"] ? renderJournalForm() : renderJournalList())}

      {activeTransaction === "Cheque Bounce" &&
        (transactionFormMode?.["Cheque Bounce"] ? renderChequeBounceForm() : renderChequeBounceList())}

      {activeTransaction === "PDC Docket" &&
        (transactionFormMode?.["PDC Docket"] ? renderPDCDocketForm() : renderPDCDocketList())}

      {activeTransaction === "Contra" &&
        (transactionFormMode?.["Contra"] ? renderContraForm() : renderContraList())}

      {activeTransaction === "Collection Voucher" &&
        (transactionFormMode?.["Collection Voucher"]
          ? renderCollectionVoucherForm()
          : renderCollectionVoucherList())}
      {activeTransaction === "Bank Reconciliation / Unreconciliation" && <BankReconciliation />}
    </div>
    {transactionFormExitDialog}
      <dialog
        ref={pdcPrintDialog}
        className="pdc-print-preview"
        aria-labelledby="pdc-print-preview-title"
        onClose={() => {
          pdcPrintRequest.current?.abort();
          setPdcPrintPreview(null);
          setPdcPrintReady(false);
        }}
      >
        <div className="pdc-print-preview-layout">
          <header className="pdc-print-preview-toolbar">
            <div>
              <h2 id="pdc-print-preview-title">PDC Docket Print Preview</h2>
              <p>A4 portrait</p>
            </div>
            <div className="pdc-print-preview-actions">
              <button type="button" disabled={!pdcPrintReady} onClick={() => pdcPrintFrame.current?.contentWindow?.print()}>
                <Printer size={15} /> Print
              </button>
              <button type="button" onClick={() => pdcPrintDialog.current.close()}>Close</button>
            </div>
          </header>
          {pdcPrintPreview?.html ? (
            <iframe
              ref={pdcPrintFrame}
              className="pdc-print-preview-frame"
              title="PDC docket pages"
              srcDoc={pdcPrintPreview.html}
              onLoad={() => setPdcPrintReady(true)}
            />
          ) : pdcPrintPreview?.error ? (
            <p className="pdc-print-preview-status" role="alert">{pdcPrintPreview.error}</p>
          ) : (
            <p className="pdc-print-preview-status" role="status">Loading PDC print details…</p>
          )}
        </div>
      </dialog>
    </>
  );
};
export default Transaction;
