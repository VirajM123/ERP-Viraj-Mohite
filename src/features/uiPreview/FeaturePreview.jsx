import React, { useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useFormExitGuard } from "../../components/UnsavedChangesDialog";
import { appConfirm } from "../../components/dialogService";
import { API_URL } from "../../api/config";
import { authenticatedFetch } from "../../api/client";
import { businessDateIST } from "../../utils/businessDate";
import CollectionReconciliation from "../../CollectionReconciliation";
import { submitPurchaseOrderDraft } from "../../utils/purchaseOrderDraftSave";
import {
  buildPurchaseOrderOutput,
  createPurchaseOrderExcel,
  createPurchaseOrderPdf,
  renderPurchaseOrderPrintDocument,
} from "../../utils/purchaseOrderOutput";
import { isPurchaseOrderExpired } from "../../../shared/purchaseOrderExpiry.js";
import {
  ChevronLeft, ChevronRight, Eye, FileText, Plus, Trash2, Printer, RefreshCw, Save, X, Pencil, Search, CheckCircle2,
  SlidersHorizontal, ChevronDown,
} from "lucide-react";
import "./FeaturePreview.css";
import * as XLSX from "xlsx";

const previewRows = {
  mobile: [
    ["MO-2601","18-Dec-2026","Rahul Patil","C0012","Shree Kirana Mart","Pune","Tata Consumer","48","₹18,640","Demo: Stock review","Demo: Ready","Demo: Not submitted","—"],
    ["MO-2602","18-Dec-2026","Neha Singh","C0084","Om Foods","Nagpur","Nestle","72","₹24,880","Demo: Stock review","Demo: Ready","Demo: Not submitted","—"],
    ["MO-2603","18-Dec-2026","Rahul Patil","C0131","Aarti Stores","Pune","HUL","36","₹11,920","Demo: Stock review","Demo: Review required","Demo: Not submitted","—"],
  ],
};

const goodsReceiptLines = [
  ["1","Parle-G Gold","PCS","B2401","15.00","2027-06-30","238","2","0","240","238","2","240","Sample receipt","PO-LINE-1"],
  ["2","Lay's Classic","PCS","B2408","20.00","2027-05-31","144","0","0","144","144","0","144","Sample receipt","PO-LINE-2"],
];

const previewFilterDefaults = {
  order: { fromDate: "2026-12-01", toDate: "2026-12-18", salesman: "All", customer: "All", area: "All", company: "All", godown: "All", validation: "All", billing: "All", search: "" },
  purchaseOrder: { fromDate: "", toDate: "", supplier: "All", company: "All", godown: "All", approval: "All", fulfillment: "All", search: "" },
  goodsReceipt: { fromDate: "", toDate: "", supplier: "All", company: "All", godown: "All", approval: "All", invoice: "All", match: "All", search: "" },
  reorder: { company: "All", godown: "All", supplier: "All", priority: "All", search: "" },
  physicalCount: { countNumber: "", countDate: "", company: "All", godown: "All", countedBy: "All", status: "All", search: "" },
  collection: { loadNumber: "All", loadDate: "", salesman: "All", collectionDate: "", company: "All", search: "" },
  profitability: { fromDate: "2026-04-01", toDate: "2026-12-18", company: "All", godown: "All", product: "", category: "All", customer: "", area: "All", salesman: "All", search: "" },
};

function usePreviewFilters(defaults, dateRange = null) {
  const [draft, setDraft] = useState(defaults);
  const [applied, setApplied] = useState(defaults);
  const [error, setError] = useState("");

  const update = (name, value) => {
    setDraft((current) => ({ ...current, [name]: value }));
  };

  const apply = () => {
    if (dateRange) {
      const [fromField, toField] = dateRange;
      if (draft[fromField] && draft[toField] && draft[fromField] > draft[toField]) {
        setError("From date must be on or before To date.");
        return false;
      }
    }
    setError("");
    setApplied({ ...draft });
    return true;
  };

  const clear = () => {
    setDraft(defaults);
    setApplied(defaults);
    setError("");
  };

  const updateSearch = (value) => {
    setDraft((current) => ({ ...current, search: value }));
    setApplied((current) => ({ ...current, search: value }));
  };

  return { draft, applied, update, updateSearch, apply, clear, error };
}

function parsePreviewDate(value) {
  if (!value) return null;
  const isoDate = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (isoDate) return new Date(Number(isoDate[1]), Number(isoDate[2]) - 1, Number(isoDate[3]));
  const displayDate = /^(\d{1,2})-([A-Za-z]{3})-(\d{4})$/.exec(value);
  if (!displayDate) return null;
  const month = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"]
    .findIndex((name) => name.toLowerCase() === displayDate[2].toLowerCase());
  return month < 0 ? null : new Date(Number(displayDate[3]), month, Number(displayDate[1]));
}

function isWithinPreviewDateRange(value, from, to) {
  const date = parsePreviewDate(value);
  const fromDate = parsePreviewDate(from);
  const toDate = parsePreviewDate(to);
  return (!fromDate || (date && date >= fromDate)) && (!toDate || (date && date <= toDate));
}

function isSamePreviewDate(displayValue, inputValue) {
  if (!inputValue) return true;
  const displayDate=parsePreviewDate(displayValue);
  const inputDate=parsePreviewDate(inputValue);
  return Boolean(displayDate&&inputDate&&displayDate.getTime()===inputDate.getTime());
}

function Status({ value }) {
  const rawValue = String(value);
  const normalized = rawValue.toLowerCase();
  const isPreviewValue = /^(demo|preview|illustrative)\s*:/i.test(rawValue);
  const displayValue = rawValue.replace(/^(demo|preview|illustrative)\s*:\s*/i, "");
  const tone = !isPreviewValue && /approved|ready|success|matched|completed|verified|closed/.test(normalized)
    ? "success"
    : !isPreviewValue && /pending|review|low|warning|critical|in progress/.test(normalized)
      ? "warning"
      : !isPreviewValue && /reject|failed|shortage|expired|cancel/.test(normalized)
        ? "danger"
        : "neutral";
  return <span className={`native-status ${tone}`} title={isPreviewValue ? "Illustrative status" : undefined}>{displayValue}</span>;
}

const stockQuantityFormatter = new Intl.NumberFormat("en-IN", { maximumFractionDigits: 20 });
const stockValueFormatter = new Intl.NumberFormat("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const formatStockQuantity = (value) => Number.isFinite(Number(value)) ? stockQuantityFormatter.format(Number(value)) : String(value ?? "");
const formatStockValue = (value) => {
  const amount=Number(value)||0;
  return amount<0?`-₹${stockValueFormatter.format(Math.abs(amount))}`:`₹${stockValueFormatter.format(amount)}`;
};
const formatSignedStockValue = (value) => Number(value)>0?`+${formatStockValue(value)}`:formatStockValue(value);
const reconciliationLineCost = (line) => {
  const rawCost = Object.prototype.hasOwnProperty.call(line || {}, "inventoryCost")
    ? line.inventoryCost
    : line.purchaseRate;
  if (rawCost === null || rawCost === undefined || rawCost === "") return null;
  const cost = Number(rawCost);
  return Number.isFinite(cost) && cost >= 0 ? cost : null;
};
const reconciliationLineDifferenceValue = (line, useStoredValue = true) => {
  const difference = Number(line.difference);
  if (line.countStatus !== "Counted" || !Number.isFinite(difference) ||
      line.adjustmentType === "Requires Investigation") return null;
  if (useStoredValue && line.differenceValue !== null && line.differenceValue !== undefined && line.differenceValue !== "") {
    const storedValue = Number(line.differenceValue);
    if (Number.isFinite(storedValue)) return storedValue;
  }
  if (difference === 0) return 0;
  const cost = reconciliationLineCost(line);
  return cost === null ? null : Number((difference * cost).toFixed(2));
};

function PageHeader({ eyebrow, title, actions, icon = null, badges = [] }) {
  return (
    <header className="ts-sales-page-header">
      <div>
        <span className="sales-invoice-heading-icon" aria-hidden="true">{icon || <FileText size={16}/>}</span>
        <h1>{title}</h1>
        <p>{eyebrow}</p>
      </div>
      {badges.length > 0 && <div className="native-header-badges">{badges.map((badge)=><span key={badge.label}>{badge.label}: <strong>{badge.value}</strong></span>)}</div>}
      {actions && <div className="ts-sales-page-actions">{actions}</div>}
    </header>
  );
}

function PreviewNotice({ children = "Preview only — illustrative data. Nothing is saved or posted to the ERP." }) {
  return <div className="native-preview-notice" role="note">{children}</div>;
}

function Tabs({ tabs, current, onChange }) {
  return (
    <div className="native-tabs">
      {tabs.map((tab) => (
        <button type="button" key={tab} className={current === tab ? "active" : ""} onClick={() => onChange(tab)}>
          {tab}
        </button>
      ))}
    </div>
  );
}

function FilterBar({ children, onApply, onClear, error }) {
  return (
    <div className="native-filterbar">
      {children}
      {onApply && (
        <div className="native-filter-actions">
          <span role={error ? "alert" : "status"}>{error || "Use filters to refine results."}</span>
          <button type="button" className="native-btn secondary" onClick={onClear}>Clear</button>
          <button type="button" className="native-btn primary" onClick={onApply}>Apply</button>
        </div>
      )}
    </div>
  );
}

function SearchFilterToolbar({ filters, children, placeholder = "Search records", onSearchChange }) {
  const [open,setOpen]=useState(false);
  const apply=()=> {
    if (filters.apply()) setOpen(false);
  };
  const clear=()=> {
    filters.clear();
    setOpen(false);
  };
  return (
    <div className="native-search-filter-shell ts-filter-launch-row">
      <div className="native-search-filter-row ts-reference-list-toolbar">
        <label className="native-reference-search ts-reference-list-search">
          <Search size={15} aria-hidden="true"/>
          <input
            type="search"
            value={filters.draft.search || ""}
            onChange={(event)=>{filters.updateSearch(event.target.value);onSearchChange?.();}}
            placeholder={placeholder}
            aria-label={placeholder}
          />
        </label>
        <button type="button" className={`native-filter-button ts-open-filter-button ${open ? "active" : ""}`} aria-expanded={open} onClick={()=>setOpen((value)=>!value)}>
          <SlidersHorizontal size={15}/>
          Apply Filter
          <ChevronDown size={15}/>
        </button>
      </div>
      {open && (
        <FilterBar onApply={apply} onClear={clear} error={filters.error}>
          {children}
        </FilterBar>
      )}
    </div>
  );
}

function Field({ label, value, options, type = "text", span = false, onChange, disabled = false }) {
  const inputProps=onChange
    ? {value:value??"",onChange:(event)=>onChange(event.target.value)}
    : {defaultValue:value};
  return (
    <label className={`native-field ${span ? "span-2" : ""}`}>
      <span>{label}</span>
      {options ? (
        <select {...inputProps} disabled={disabled}>
          {options.map((option) => <option key={option} value={option}>{option}</option>)}
        </select>
      ) : (
        <input {...inputProps} type={type} disabled={disabled} />
      )}
    </label>
  );
}

function Summary({ items }) {
  return (
    <div className="native-summary">
      {items.map((item) => (
        <div className="native-summary-item" key={item.label}>
          <span>{item.label}</span>
          <strong>{item.value}</strong>
        </div>
      ))}
    </div>
  );
}

function NativeGrid({
  columns,
  rows,
  selectable = false,
  selected = [],
  onToggleRow,
  onToggleAll,
  actions = false,
  onView,
  onEdit,
  canEditRow,
  onApprove,
  onCancel,
  canApproveRow,
  canCancelRow,
  pageSize = false,
  getRowKey,
  viewLabel = "View details",
  editLabel = "Edit record",
  columnTitles = [],
  cellTitles = [],
}) {
  const [page, setPage] = useState(1);
  const initialPageSize = typeof pageSize === "number" && pageSize > 0 ? pageSize : 10;
  const [rowsPerPage, setRowsPerPage] = useState(initialPageSize);
  const rowsSignature=JSON.stringify(rows,(_key,value)=>React.isValidElement(value)
    ? {type:typeof value.type==="string"?value.type:value.type?.name,key:value.key,value:value.props?.value,disabled:value.props?.disabled,checked:value.props?.checked}
    : value);
  useEffect(() => setPage(1), [rowsSignature]);

  const pageCount = pageSize ? Math.max(1, Math.ceil(rows.length / rowsPerPage)) : 1;
  const currentPage = Math.min(page, pageCount);
  const startIndex = pageSize ? (currentPage - 1) * rowsPerPage : 0;
  const endIndex = pageSize ? Math.min(startIndex + rowsPerPage, rows.length) : rows.length;
  const visibleRows = pageSize ? rows.slice(startIndex, endIndex) : rows;
  const rowKeys = visibleRows.map((row, index) => getRowKey?.(row, startIndex + index) ?? startIndex + index);
  const allVisibleSelected = rowKeys.length > 0 && rowKeys.every((key) => selected.includes(key));
  return (
    <>
      <section className="native-grid-card ts-grid-card">
      <div className="native-grid-scroll ts-grid-scroll">
        <table className="native-grid ts-sales-grid">
          <thead>
            <tr>
              {selectable && <th className="selection-col"><input type="checkbox" aria-label="Select visible rows" checked={allVisibleSelected} onChange={() => onToggleAll?.(rowKeys)}/></th>}
              {columns.map((column, index) => <th key={column} title={columnTitles[index]} className={/Amount|Qty|Value|Gross|Net|Margin|Difference|Rate/.test(column)?"numeric":""}>{column}</th>)}
              {actions && <th className="actions-col">Action</th>}
            </tr>
          </thead>
          <tbody>
            {visibleRows.map((row, rowIndex) => {
              const rowNumber = startIndex + rowIndex;
              const rowKey = rowKeys[rowIndex];
              return (
                <tr key={rowKey} className={selected.includes(rowKey) ? "selected" : ""}>
                  {selectable && <td className="selection-col"><input type="checkbox" aria-label={`Select row ${rowNumber + 1}`} checked={selected.includes(rowKey)} onChange={() => onToggleRow?.(rowKey, row, rowNumber)}/></td>}
                  {row.map((cell, cellIndex) => (
                    <td key={cellIndex} title={cellTitles[rowNumber]?.[cellIndex]} className={/Amount|Qty|Qty\.|Value|Gross|Net|Margin|Difference|Rate/.test(columns[cellIndex] || "") ? "numeric" : ""}>
                      {/^(Ready|Pending|Approved|Rejected|Completed|Failed|Low Stock|Review|Matched|Success|In Progress|Critical|High|Normal|Closed|Verified|Unverified|Counted|Not Counted|Explicit Zero|Shortage|Excess)$/.test(String(cell)) || /^(Demo|Preview|Illustrative)\s*:/i.test(String(cell)) ? <Status value={cell}/> : cell}
                    </td>
                  ))}
                  {actions && (
                    <td className="actions-col">
                      <div className="native-row-actions ts-row-actions">
                        {onView && <button type="button" className="view" title={viewLabel} aria-label={viewLabel} onClick={() => onView(rowNumber)}><Eye size={15}/></button>}
                        {onEdit && canEditRow?.(rowNumber) !== false && <button type="button" className="edit" title={editLabel} aria-label={editLabel} onClick={() => onEdit(rowNumber)}><Pencil size={14}/></button>}
                        {onApprove && canApproveRow?.(rowNumber) !== false && <button type="button" className="approve" title="Approve reconciliation" aria-label="Approve reconciliation" onClick={() => onApprove(rowNumber)}><CheckCircle2 size={14}/></button>}
                        {onCancel && canCancelRow?.(rowNumber) !== false && <button type="button" className="delete" title="Cancel reconciliation" aria-label="Cancel reconciliation" onClick={() => onCancel(rowNumber)}><X size={14}/></button>}
                      </div>
                    </td>
                  )}
                </tr>
              );
            })}
            {rows.length === 0 && (
              <tr><td className="native-grid-empty" colSpan={columns.length + Number(selectable) + Number(actions)}>No records match the current filters.</td></tr>
            )}
          </tbody>
        </table>
      </div>
      {pageSize && (
        <div className="native-grid-footer ts-grid-footer">
          <div>Showing <strong>{rows.length === 0 ? 0 : startIndex + 1}</strong> to <strong>{endIndex}</strong> of <strong>{rows.length}</strong> entries</div>
          <div className="native-pagination-wrap">
            <select aria-label="Rows per page" value={rowsPerPage} onChange={(event) => { setRowsPerPage(Number(event.target.value)); setPage(1); }}>
              {[10, 25, 50, 100].map((size) => <option key={size} value={size}>{size}</option>)}
            </select>
            <div className="native-pagination ts-pagination">
              <button type="button" title="Previous page" aria-label="Previous page" disabled={currentPage <= 1} onClick={() => setPage((value) => Math.max(1, value - 1))}><ChevronLeft size={15}/></button>
              {(() => {
                const visible=[1];
                if(pageCount<=7){for(let value=2;value<=pageCount;value+=1)visible.push(value)}
                else {
                  visible.push(currentPage-1,currentPage,currentPage+1);
                  if(currentPage<=3){visible.push(2,3,4)}
                  if(currentPage>=pageCount-2){visible.push(pageCount-3,pageCount-2,pageCount-1)}
                  visible.push(pageCount);
                }
                const sorted=[...new Set(visible)].filter((value)=>value>=1&&value<=pageCount).sort((a,b)=>a-b);
                return sorted.map((pageNumber,index)=><span key={pageNumber} className="native-page-button-group">{index>0&&pageNumber-sorted[index-1]>1?<span className="native-page-ellipsis">…</span>:null}<button type="button" className={pageNumber===currentPage?"active":""} aria-current={pageNumber===currentPage?"page":undefined} aria-label={`Page ${pageNumber}`} onClick={()=>setPage(pageNumber)}>{pageNumber}</button></span>);
              })()}
              <button type="button" title="Next page" aria-label="Next page" disabled={currentPage >= pageCount} onClick={() => setPage((value) => Math.min(pageCount, value + 1))}><ChevronRight size={15}/></button>
            </div>
          </div>
        </div>
      )}
      </section>
    </>
  );
}

function Drawer({ title, onClose, children }) {
  return (
    <>
      <button type="button" className="native-drawer-shade" aria-label="Close details" onClick={onClose}/>
      <aside className="native-drawer" role="dialog" aria-label={title}>
        <div className="native-drawer-header"><strong>{title}</strong><button type="button" aria-label="Close" onClick={onClose}><X size={16}/></button></div>
        <div className="native-drawer-body">{children}</div>
      </aside>
    </>
  );
}

function Dialog({ title, onClose, children, footer }) {
  return (
    <div className="native-modal-shade" role="presentation">
      <section className="native-modal" role="dialog" aria-modal="true" aria-label={title}>
        <div className="native-modal-header"><strong>{title}</strong><button type="button" aria-label="Close" onClick={onClose}><X size={16}/></button></div>
        <div className="native-modal-body">{children}</div>
        <div className="native-modal-footer">{footer || <button type="button" className="native-btn secondary" onClick={onClose}>Close Preview</button>}</div>
      </section>
    </div>
  );
}

function EntryGrid({ title, columns, initialRows }) {
  const { rows, addRow, clearRows, removeRow, updateCell } = useEditableRows(initialRows);
  return (
    <section className="purchase-billing-section purchase-product-section">
      <div className="billing-section-heading billing-product-heading">
        <div className="billing-product-toolbar">
          <div className="billing-section-title"><span className="purchase-section-dot"/><h3>{title}</h3></div>
          <button type="button" className="billing-toolbar-button" onClick={addRow}><Plus size={14}/>Add Row</button>
          <button type="button" className="billing-toolbar-button" onClick={clearRows}>Clear All</button>
        </div>
      </div>
      <EditablePurchaseGrid columns={columns} rows={rows} onCellChange={updateCell} onRemove={removeRow}/>
    </section>
  );
}

function EditablePurchaseGrid({ columns, rows, onCellChange, onRemove }) {
  return (
    <div className="product-entry-container purchase-product-scroll">
      <div className="erp-table-container purchase-table-width">
        <table className="product-entry-table purchase-product-table">
          <thead><tr>{columns.map((column)=><th key={column}>{column}</th>)}<th>Action</th></tr></thead>
          <tbody>
            {rows.map((row,rowIndex)=>(
              <tr key={row.id}>
                {row.values.map((value,columnIndex)=>(
                  <td key={columnIndex}><input className="erp-input" value={value} onChange={(event)=>onCellChange(row.id,columnIndex,event.target.value)}/></td>
                ))}
                <td><button type="button" className="btn-delete" title="Remove" aria-label={`Remove row ${rowIndex+1}`} onClick={()=>onRemove(row.id)}><Trash2 size={14}/></button></td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

function useEditableRows(initialRows) {
  const [rows,setRows]=useState(()=>initialRows.map((values,id)=>({id,values})));
  const addRow=()=>setRows((current)=>[...current,{id:current.reduce((max,row)=>Math.max(max,row.id),-1)+1,values:Array(initialRows[0]?.length||0).fill("")}]);
  const clearRows=()=>setRows([]);
  const removeRow=(id)=>setRows((current)=>current.filter((row)=>row.id!==id));
  const updateCell=(id,columnIndex,value)=>setRows((current)=>current.map((row)=>row.id===id?{...row,values:row.values.map((cell,index)=>index===columnIndex?value:cell)}:row));
  const resetRows=(nextRows=initialRows)=>setRows(nextRows.map((values,id)=>({id,values:[...values]})));
  return {rows,addRow,clearRows,removeRow,updateCell,resetRows};
}

function EntryField({ label, value, options, type = "text" }) {
  return (
    <div className="labeled-input">
      <label>{label}</label>
      {options ? (
        <select className="erp-select" defaultValue={value}>
          {options.map((option) => <option key={option} value={option}>{option}</option>)}
        </select>
      ) : (
        <input className="erp-input" type={type} defaultValue={value}/>
      )}
    </div>
  );
}

function FeatureEntryForm({ title, fields, columns, rows, onCancel }) {
  const { markDirty, requestCancel, dialog } = useFormExitGuard();
  return (
    <div className="native-preview-page purchase-preview-page" onChangeCapture={markDirty} onClickCapture={(event) => { if (event.target.closest(".billing-toolbar-button, .btn-delete")) markDirty(); }}>
      {dialog}
      <div className="purchase-billing-page purchase-invoice-compact native-feature-preview">
        <div className="purchase-billing-card">
          <header className="purchase-billing-header">
            <div className="purchase-billing-title-wrap"><h2>{title}</h2><span className="purchase-billing-badge">Preview</span></div>
            <div className="purchase-billing-header-actions">
              <button type="button" className="erp-form-cancel-button" onClick={() => requestCancel(onCancel)}><X size={14}/>Cancel</button>
              <button type="button" className="purchase-header-btn purchase-header-save-invoice" disabled><Save size={14}/>Save Preview</button>
            </div>
          </header>
          <section className="purchase-billing-section purchase-header-section">
            <div className="purchase-section-heading">
              <div className="purchase-section-title"><span className="purchase-section-dot"/><h3>Entry Details</h3></div>
            </div>
            <div className="purchase-header-grid">
              {fields.map((field)=><EntryField key={field.label} {...field}/>)}
            </div>
          </section>
          <EntryGrid title="Product / Reconciliation Details" columns={columns} initialRows={rows}/>
          <div className="purchase-footer-actions" style={{padding:"6px 12px",justifyContent:"space-between"}}>
            <span className="native-entry-preview-note">Demonstration only — sample values are not saved or posted.</span>
          </div>
        </div>
      </div>
    </div>
  );
}

function MobileOrderBilling({ view }) {
  const [currentView,setCurrentView]=useState(view);
  const [tab,setTab]=useState("Orders");
  const [selected,setSelected]=useState([]);
  const [drawer,setDrawer]=useState(null);
  const [dialog,setDialog]=useState(null);
  const filters=usePreviewFilters(previewFilterDefaults.order,["fromDate","toDate"]);
  const godownByOrder={"MO-2601":"Main Godown","MO-2602":"Market Yard","MO-2603":"Main Godown"};
  const orderLines={
    "MO-2601":[["Parle-G Gold","15.00","B2401","48","96","12.75","5%","18%","₹612"],["Lay's Classic","20.00","B2408","24","48","18.20","0%","18%","₹437"]],
    "MO-2602":[["Tata Salt","28.00","B2399","72","160","24.50","0%","18%","₹1,764"]],
    "MO-2603":[["Himalaya Soap","55.00","B2211","36","12","48.00","0%","18%","₹1,728"]],
  };
  const filteredOrders=previewRows.mobile.filter((row)=>(
    isWithinPreviewDateRange(row[1],filters.applied.fromDate,filters.applied.toDate)
    && (filters.applied.salesman==="All"||row[2]===filters.applied.salesman)
    && (filters.applied.customer==="All"||row[3]===filters.applied.customer)
    && (filters.applied.area==="All"||row[5]===filters.applied.area)
    && (filters.applied.company==="All"||row[6]===filters.applied.company)
    && (filters.applied.godown==="All"||godownByOrder[row[0]]===filters.applied.godown)
    && (filters.applied.validation==="All"||row[10].replace(/^Demo:\s*/,"")===filters.applied.validation)
    && (filters.applied.billing==="All"||row[11].replace(/^Demo:\s*/,"")===filters.applied.billing)
    && row.join(" ").toLowerCase().includes(filters.applied.search.toLowerCase())
  ));
  const selectedOrders=previewRows.mobile.filter((row)=>selected.includes(row[0]));
  const toggleAll=(visibleKeys)=>setSelected((current)=>{
    const allSelected=visibleKeys.every((key)=>current.includes(key));
    return allSelected?current.filter((key)=>!visibleKeys.includes(key)):[...new Set([...current,...visibleKeys])];
  });
  if(currentView==="entry") return <FeatureEntryForm title="Mobile Order Billing" onCancel={()=>setCurrentView("list")} fields={[
    {label:"Order Reference",value:"MO-2601"},
    {label:"Order Date",value:"2026-12-18",type:"date"},
    {label:"Salesman",value:"Rahul Patil",options:["Rahul Patil","Neha Singh","Amit Kumar"]},
    {label:"Customer",value:"Shree Kirana Mart",options:["Shree Kirana Mart","Om Foods","Aarti Stores"]},
    {label:"Company",value:"Tata Consumer",options:["Tata Consumer","Nestle","HUL"]},
    {label:"Godown",value:"Main Godown",options:["Main Godown","Market Yard"]},
    {label:"Bill Type",value:"Credit",options:["Credit","Cash"]},
    {label:"Invoice Series",value:"UE",options:["UE","US"]},
  ]} columns={["Product Code","Product Name","Batch","Unit","Order Qty","Available Qty","Rate","Discount","Tax","Amount"]} rows={[
    ["P001","Parle-G Gold","B2401","PCS","48","96","12.75","5%","18%","₹612"],
    ["P002","Lay's Classic","B2408","PCS","24","48","18.20","0%","18%","₹437"],
  ]}/>;
  return (
    <div className="native-preview-page erp-transaction-list-page sales-invoice-modern">
      <PageHeader eyebrow="Sales" title="Mobile Order Billing" badges={[{label:"Orders",value:filteredOrders.length},{label:"Pending",value:filteredOrders.filter((row)=>row[11].includes("Not submitted")).length},{label:"Review",value:filteredOrders.filter((row)=>row[10].includes("Review required")).length},{label:"Selected",value:selectedOrders.length}]} actions={<><button type="button" className="native-btn secondary" disabled title="Mobile order source is unavailable"><RefreshCw size={14}/>Refresh unavailable</button><button type="button" className="native-btn primary" disabled={!selectedOrders.length} onClick={()=>setDialog("billing")}>Review Invoice Preview</button></>}/>
      <Tabs tabs={["Orders","Bulk Conversion"]} current={tab} onChange={setTab}/>
      {tab==="Orders"?<>
        <PreviewNotice/>
        <SearchFilterToolbar filters={filters} placeholder="Search orders, customer or document number">
          <Field label="From Date" value={filters.draft.fromDate} type="date" onChange={(value)=>filters.update("fromDate",value)}/>
          <Field label="To Date" value={filters.draft.toDate} type="date" onChange={(value)=>filters.update("toDate",value)}/>
          <Field label="Salesman" value={filters.draft.salesman} options={["All","Rahul Patil","Neha Singh"]} onChange={(value)=>filters.update("salesman",value)}/>
          <Field label="Customer" value={filters.draft.customer} options={["All","C0012","C0084","C0131"]} onChange={(value)=>filters.update("customer",value)}/>
          <Field label="Area" value={filters.draft.area} options={["All","Pune","Nagpur"]} onChange={(value)=>filters.update("area",value)}/>
          <Field label="Company" value={filters.draft.company} options={["All","Tata Consumer","Nestle","HUL"]} onChange={(value)=>filters.update("company",value)}/>
          <Field label="Godown" value={filters.draft.godown} options={["All","Main Godown","Market Yard"]} onChange={(value)=>filters.update("godown",value)}/>
          <Field label="Validation" value={filters.draft.validation} options={["All","Ready","Review required"]} onChange={(value)=>filters.update("validation",value)}/>
          <Field label="Billing Status" value={filters.draft.billing} options={["All","Not submitted"]} onChange={(value)=>filters.update("billing",value)}/>
        </SearchFilterToolbar>
        <NativeGrid title="Mobile Orders — Illustrative" columns={["Order","Date","Salesman","Customer Code","Customer","Area","Company","Qty","Amount","Stock","Validation","Billing","Invoice"]} rows={filteredOrders} selectable selected={selected} getRowKey={(row)=>row[0]} onToggleRow={(orderId)=>setSelected((items)=>items.includes(orderId)?items.filter((item)=>item!==orderId):[...items,orderId])} onToggleAll={toggleAll} actions onView={(index)=>setDrawer(filteredOrders[index])} pageSize/>
      </>:<>
        {(() => {
          const bulkRows=selectedOrders.map((row)=>[row[0],row[4],row[7],row[8],row[10],"Demo: Not submitted","—"]);
          return <>
            <PreviewNotice>Bulk conversion is a local review only. No orders are submitted and no invoices are created.</PreviewNotice>
            <NativeGrid title="Bulk Conversion Preview" columns={["Order","Customer","Qty","Amount","Validation","Preview Status","Invoice"]} rows={bulkRows} pageSize/>
            <div className="native-selection-footer"><span>Retry is unavailable because no batch operation exists.</span><button type="button" className="native-btn secondary" disabled>Retry unavailable</button><button type="button" className="native-btn primary" disabled={!bulkRows.length} onClick={()=>setDialog("bulk")}>Review Bulk Preview</button></div>
          </>;
        })()}
      </>}
      {drawer&&<Drawer title={`${drawer[0]} — ${drawer[4]}`} onClose={()=>setDrawer(null)}>
        <Summary items={[{label:"Customer",value:`${drawer[3]} · ${drawer[4]}`},{label:"Order Date",value:drawer[1]},{label:"Stock",value:drawer[9]},{label:"Sample Amount",value:drawer[8]}]}/>
        <NativeGrid title="Illustrative Order Lines" columns={["Product","MRP","Batch","Ordered","Available","Rate","Discount","Tax","Amount"]} rows={orderLines[drawer[0]]||[]}/>
        <PreviewNotice>Sample line values are not reconciled to an external order. Billing values must come from the existing Billing workflow.</PreviewNotice>
      </Drawer>}
      {dialog==="billing"&&<Dialog title="Billing Review — Preview Only" onClose={()=>setDialog(null)}>
        <FilterBar><Field label="Invoice Series" value="UE" options={["UE","US"]}/><Field label="Godown" value="Main Godown" options={["Main Godown","Market Yard"]}/><Field label="Bill Type" value="Credit" options={["Credit","Cash"]}/></FilterBar>
        <NativeGrid title="Selected Orders" columns={["Order","Customer","Qty","Sample Amount","Validation"]} rows={selectedOrders.map((row)=>[row[0],row[4],row[7],row[8],row[10]])}/>
        <PreviewNotice>No stock, rate, scheme, tax validation or invoice creation occurs in this preview.</PreviewNotice>
      </Dialog>}
      {dialog==="bulk"&&<Dialog title="Bulk Conversion — Preview Only" onClose={()=>setDialog(null)}>
        <NativeGrid title="Selected Orders" columns={["Order","Customer","Qty","Sample Amount","Validation","Preview Status"]} rows={selectedOrders.map((row)=>[row[0],row[4],row[7],row[8],row[10],"Demo: Not submitted"])}/>
        <PreviewNotice>No batch is submitted, no retry is performed, and no invoice number is generated.</PreviewNotice>
      </Dialog>}
    </div>
  );
}

const newPurchaseOrderLine = (rowKey) => ({
  rowKey,
  productId: "",
  productCode: "",
  productName: "",
  productSearch: "",
  batchNo: "",
  batchId: "",
  mfgDate: "",
  expiryDate: "",
  mrpOptions: [],
  batchOptions: [],
  unit: "",
  pack: "",
  mrp: "",
  orderedQuantity: "",
  freeQuantity: "",
  purchaseRate: "",
  discountPercent: "0",
  gstRate: "",
});

const purchaseOrderLineAmount = (line) => {
  const gross = Number(line.orderedQuantity || 0) * Number(line.purchaseRate || 0);
  const discount = gross * Number(line.discountPercent || 0) / 100;
  const taxable = gross - discount;
  return taxable + taxable * Number(line.gstRate || 0) / 100;
};

const purchaseOrderCurrency = (amount) => `₹${Number(amount || 0).toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const purchaseOrderReference = (record) =>
  `${record?.poSeries || "PO"}/${record?.poNumber || ""}`;

function PurchaseOrder({
  view,
  distributorId,
  firmId,
  canPrint = false,
  canExport = false,
  onSaved,
}) {
  const [tab, setTab] = useState(view === "entry" ? "Entry" : "List");
  const { markDirty, resetDirty, requestCancel, dialog: exitDialog } = useFormExitGuard();
  const [selectedRecord, setSelectedRecord] = useState(null);
  const [purchaseOrderRecords, setPurchaseOrderRecords] = useState([]);
  const [lookups, setLookups] = useState({ suppliers: [], companies: [], godowns: [], products: [], batches: [] });
  const [poProductDropdown, setPoProductDropdown] = useState({ rowKey: null, top: 0, left: 0, width: 650, index: 0 });
  const [poProductResults, setPoProductResults] = useState([]);
  const [poProductSearchLoading, setPoProductSearchLoading] = useState(false);
  const [poProductSearchError, setPoProductSearchError] = useState("");
  const [batchModal, setBatchModal] = useState({ open: false, rowKey: null, tab: "existing" });
  const [prospectiveBatch, setProspectiveBatch] = useState({ batchNo: ".", mfgDate: "", expDate: "", mrp: "", purchaseRate: "" });
  const poProductSearchSequence = useRef(0);
  const [form, setForm] = useState(() => ({
    poSeries: "PO",
    poDate: new Date().toISOString().slice(0, 10),
    supplierCode: "",
    companyCode: "",
    godownCode: "",
    expectedDeliveryDate: "",
    supplierReference: "",
    narration: "",
  }));
  const [lines, setLines] = useState(() => [newPurchaseOrderLine(0)]);
  const [nextLineKey, setNextLineKey] = useState(1);
  const [poLoading, setPoLoading] = useState(false);
  const [lookupLoading, setLookupLoading] = useState(false);
  const [lookupError, setLookupError] = useState("");
  const [lookupVersion, setLookupVersion] = useState(0);
  const [saving, setSaving] = useState(false);
  const [actionBusy, setActionBusy] = useState(false);
  const [outputBusy, setOutputBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(10);
  const [refreshVersion, setRefreshVersion] = useState(0);
  const filters = usePreviewFilters(previewFilterDefaults.purchaseOrder, ["fromDate", "toDate"]);

  const readApiResponse = async (response, fallbackMessage) => {
    let result;
    try {
      result = await response.json();
    } catch {
      throw new Error(fallbackMessage);
    }
    if (!response.ok || !result?.success) {
      throw new Error(result?.message || fallbackMessage);
    }
    return result;
  };
  const loadOutput = async (record, outputType) => {
    const response = await authenticatedFetch(
      `${API_URL}/purchase-orders/${encodeURIComponent(record._id)}/${outputType}-data`
    );
    const result = await readApiResponse(response, `Unable to prepare Purchase Order ${outputType}.`);
    if (String(result.record?._id) !== String(record._id)) {
      throw new Error("The requested Purchase Order output did not match the selected order.");
    }
    return buildPurchaseOrderOutput(result.record, result.firmName);
  };
  const downloadOutput = (data, mimeType, filename) => {
    const url = URL.createObjectURL(new Blob([data], { type: mimeType }));
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = filename;
    anchor.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 0);
  };
  const exportPurchaseOrder = async (record, format) => {
    if (outputBusy) return;
    setOutputBusy(true);
    setError("");
    setNotice("");
    try {
      const output = await loadOutput(record, "export");
      if (format === "Excel") {
        const workbook = await createPurchaseOrderExcel(output);
        downloadOutput(
          workbook,
          "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
          `${output.filename}.xlsx`,
        );
      } else {
        const pdf = await createPurchaseOrderPdf(output);
        downloadOutput(pdf, "application/pdf", `${output.filename}.pdf`);
      }
      setNotice(`Purchase Order ${format} exported.`);
    } catch (exportError) {
      setError(exportError.message || `Unable to export Purchase Order ${format}.`);
    } finally {
      setOutputBusy(false);
    }
  };
  const printPurchaseOrder = async (record) => {
    if (outputBusy) return;
    const printWindow = window.open("", "_blank");
    if (!printWindow) {
      setError("Allow this site to open a print window, then try again.");
      return;
    }
    printWindow.opener = null;
    setOutputBusy(true);
    setError("");
    setNotice("");
    try {
      const output = await loadOutput(record, "print");
      renderPurchaseOrderPrintDocument(printWindow.document, output);
      printWindow.focus();
      window.setTimeout(() => printWindow.print(), 150);
      setNotice("Purchase Order print view is ready.");
    } catch (printError) {
      printWindow.close();
      setError(printError.message || "Unable to prepare Purchase Order printing.");
    } finally {
      setOutputBusy(false);
    }
  };

  useEffect(() => {
    let active = true;
    setLookupLoading(true);
    authenticatedFetch(`${API_URL}/purchase-orders/lookups`)
      .then((response) => readApiResponse(response, "Unable to load Purchase Order masters."))
      .then((result) => {
        if (active) {
          setLookups({
            suppliers: result.suppliers || [],
            companies: result.companies || [],
            godowns: result.godowns || [],
            products: result.products || [],
            batches: result.batches || [],
          });
          setLookupError("");
        }
      })
      .catch((lookupError) => {
        if (active) setLookupError(lookupError.message || "Unable to load Purchase Order masters.");
      })
      .finally(() => {
        if (active) setLookupLoading(false);
      });
    return () => { active = false; };
  }, [lookupVersion]);

  useEffect(() => {
    let active = true;
    const query = new URLSearchParams({ page: String(page), limit: String(pageSize) });
    const appliedFilters = filters.applied;
    if (appliedFilters.search) query.set("search", appliedFilters.search);
    if (appliedFilters.fromDate) query.set("fromDate", appliedFilters.fromDate);
    if (appliedFilters.toDate) query.set("toDate", appliedFilters.toDate);
    if (appliedFilters.supplier !== "All") query.set("supplierCode", appliedFilters.supplier);
    if (appliedFilters.company !== "All") query.set("companyCode", appliedFilters.company);
    if (appliedFilters.godown !== "All") query.set("godownCode", appliedFilters.godown);
    if (appliedFilters.approval !== "All") query.set("approvalStatus", appliedFilters.approval);
    if (appliedFilters.fulfillment !== "All") query.set("fulfillmentStatus", appliedFilters.fulfillment);
    setPoLoading(true);
    authenticatedFetch(`${API_URL}/purchase-orders?${query}`)
      .then((response) => readApiResponse(response, "Unable to load Purchase Orders."))
      .then((result) => {
        if (!active) return;
        setPurchaseOrderRecords(result.records || []);
        setPagination(result.pagination || { page, limit: pageSize, totalRecords: 0, totalPages: 0 });
        setError("");
      })
      .catch((listError) => {
        if (!active) return;
        setPurchaseOrderRecords([]);
        setError(listError.message || "Unable to load Purchase Orders.");
      })
      .finally(() => {
        if (active) setPoLoading(false);
      });
    return () => { active = false; };
  }, [page, pageSize, filters.applied, refreshVersion]);

  const [pagination, setPagination] = useState({ page: 1, limit: 10, totalRecords: 0, totalPages: 0 });

  const updateForm = (name, value) => {
    if (name === "companyCode" || name === "godownCode") {
      void (async () => {
        const hasProducts = lines.some(line => Boolean(line.productCode));
        if (hasProducts) {
          const label = name === "companyCode" ? "Company" : "Godown";
          const confirmed = await appConfirm({
            title: `Change Purchase Order ${label}`,
            message: `Changing the ${label.toLowerCase()} requires clearing the selected product rows and their batch/MRP details. Choose Keep Editing to retain the current ${label.toLowerCase()} and rows.`,
            confirmText: "Clear Products and Change",
            cancelText: "Keep Editing",
          });
          if (!confirmed) return;
          setLines(current => current.map(line => newPurchaseOrderLine(line.rowKey)));
        }
        poProductSearchSequence.current += 1;
        setPoProductResults([]);
        setPoProductSearchError("");
        setPoProductDropdown(current => ({ ...current, rowKey: null }));
        setForm(current => ({ ...current, [name]: value }));
      })();
      return;
    }
    setForm(current => ({ ...current, [name]: value }));
  };
  const addLine = () => {
    setLines((current) => [...current, newPurchaseOrderLine(nextLineKey)]);
    setNextLineKey((current) => current + 1);
  };
  const updateLine = (rowKey, name, value) => {
    setLines((current) => current.map((line) => line.rowKey === rowKey ? { ...line, [name]: value } : line));
  };
  const fetchPurchaseOrderProducts = async (queryValues) => {
    const query = new URLSearchParams(queryValues);
    const response = await authenticatedFetch(`${API_URL}/purchase-orders/product-lookup?${query}`);
    const result = await readApiResponse(response, "Unable to search authorized Purchase Order products.");
    return result.products || [];
  };
  const dropdownPlacement = (rect) => {
    const maxWidth = Math.max(280, Math.min(900, window.innerWidth - 24));
    const width = Math.min(maxWidth, Math.max(650, rect.width));
    const edge = 12;
    const gap = 3;
    const maxHeight = Math.max(0, Math.min(380, window.innerHeight - edge * 2));
    const availableBelow = Math.max(0, window.innerHeight - rect.bottom - gap - edge);
    const availableAbove = Math.max(0, rect.top - gap - edge);
    const placeBelow = availableBelow >= Math.min(160, maxHeight) || availableBelow >= availableAbove;
    const placementHeight = Math.min(maxHeight, placeBelow ? availableBelow : availableAbove);
    const left = Math.max(edge, Math.min(rect.left, window.innerWidth - width - edge));
    return {
      top: placeBelow ? rect.bottom + gap : Math.max(edge, rect.top - placementHeight - gap),
      left,
      width,
      maxHeight: placementHeight,
    };
  };
  const searchPurchaseOrderProducts = async (rowKey, value, rect) => {
    const sequence = ++poProductSearchSequence.current;
    setPoProductDropdown({ ...dropdownPlacement(rect), rowKey, index: 0 });
    setPoProductResults([]);
    setPoProductSearchError("");
    const search = String(value || "").trim();
    if (!form.supplierCode || !form.companyCode || !form.godownCode) {
      setPoProductSearchError("Select Supplier, Company and Godown before searching products.");
      return;
    }
    if (search.length < 2) {
      if (search) setPoProductSearchError("Enter at least two characters to search products.");
      return;
    }
    setPoProductSearchLoading(true);
    try {
      const products = await fetchPurchaseOrderProducts({
        supplierCode: form.supplierCode,
        companyCode: form.companyCode,
        godownCode: form.godownCode,
        q: search,
      });
      if (sequence !== poProductSearchSequence.current) return;
      setPoProductResults(products);
    } catch (searchError) {
      if (sequence === poProductSearchSequence.current) {
        setPoProductSearchError(searchError.message || "Unable to search authorized Purchase Order products.");
      }
    } finally {
      if (sequence === poProductSearchSequence.current) setPoProductSearchLoading(false);
    }
  };
  const choosePurchaseOrderProduct = (rowKey, product) => {
    const productCode = String(product.productCode || product.ProdCode || product.code || "").trim();
    const productName = String(product.productName || product.ProdName || product.name || "").trim();
    const mrpOptions = (product.mrpOptions || []).map(Number).filter(value => Number.isFinite(value) && value > 0);
    const mrp = Number(product.mrp);
    if (!mrpOptions.length) {
      setError("No valid MRP is configured for this product. Please configure its MRP through the authorized master-data workflow before continuing.");
      return;
    }
    if (!Number.isFinite(mrp) || mrp <= 0 || !mrpOptions.some(value => Math.abs(value - mrp) < 0.000001)) {
      setError("Select a valid MRP configured for this product before continuing.");
      return;
    }
    const batchOptions = product.batchOptions || [];
    const batchId = String(product.batchId || "");
    const batchNo = String(product.batchNo || "");
    setLines((current) => current.map((line) => line.rowKey !== rowKey ? line : ({
      ...line,
      productId: String(product.productId || product._id || ""),
      productCode,
      productName,
      productSearch: `${productCode} - ${productName}`,
      batchId,
      batchNo,
      mfgDate: String(product.mfgDate || ""),
      expiryDate: String(product.expiryDate || ""),
      mrp: String(mrp),
      mrpOptions,
      batchOptions,
      unit: String(product.basicUnit || product.DefaultUnit || product.defaultUnit || line.unit || "").trim(),
      pack: String(product.boxPack ?? product.BoxPack ?? line.pack ?? ""),
      purchaseRate: product.purchaseRate === null || product.purchaseRate === undefined ? "" : String(product.purchaseRate),
      gstRate: product.gst === null || product.gst === undefined ? "" : String(product.gst),
    })));
    setPoProductDropdown((current) => ({ ...current, rowKey: null }));
    setPoProductSearchError("");
    setProspectiveBatch({
      batchNo: "",
      mfgDate: "",
      expDate: "",
      mrp: String(mrp),
      purchaseRate: product.purchaseRate === null || product.purchaseRate === undefined ? "" : String(product.purchaseRate),
    });
    setBatchModal({ open: true, rowKey, tab: "existing" });
  };
  const startNew = () => {
    poProductSearchSequence.current += 1;
    setSelectedRecord(null);
    setForm({
      poSeries: "PO",
      poDate: new Date().toISOString().slice(0, 10),
      supplierCode: "",
      companyCode: "",
      godownCode: "",
      expectedDeliveryDate: "",
      supplierReference: "",
      narration: "",
    });
    setLines([newPurchaseOrderLine(0)]);
    setNextLineKey(1);
    setError("");
    setNotice("");
    setPoProductResults([]);
    setPoProductSearchError("");
    setPoProductDropdown(current => ({ ...current, rowKey: null }));
    resetDirty();
    setTab("Entry");
  };
  const openEdit = (record) => {
    if (!["Draft", "Rejected"].includes(record.approvalStatus)) {
      setError("Only Draft or Rejected Purchase Orders can be edited.");
      return;
    }
    setSelectedRecord(record);
    setForm({
      poSeries: record.poSeries || "PO",
      poDate: String(record.poDate || "").slice(0, 10),
      supplierCode: record.supplierCode || "",
      companyCode: record.companyCode || "",
      godownCode: record.godownCode || "",
      expectedDeliveryDate: String(record.expectedDeliveryDate || "").slice(0, 10),
      supplierReference: record.supplierReference || "",
      narration: record.narration || "",
    });
    const existingLines = (record.lines || []).map((line, index) => ({
      rowKey: index,
      productId: line.productId || "",
      productCode: line.productCode || "",
      productName: line.productName || "",
      productSearch: `${line.productCode || ""} - ${line.productName || ""}`.trim(),
      batchNo: line.batchNo || "",
      batchId: line.batchId || "",
      mfgDate: line.mfgDate || "",
      expiryDate: line.expiryDate || "",
      mrpOptions: [],
      batchOptions: [],
      unit: line.unit || "",
      pack: line.pack || "",
      mrp: line.mrp ?? "",
      orderedQuantity: line.orderedQuantity ?? "",
      freeQuantity: line.freeQuantity ?? "",
      purchaseRate: line.purchaseRate ?? "",
      discountPercent: line.discountPercent ?? "0",
      gstRate: line.gstRate ?? "",
    }));
    setLines(existingLines.length ? existingLines : [newPurchaseOrderLine(0)]);
    setNextLineKey(existingLines.length);
    setError("");
    setNotice("");
    resetDirty();
    setTab("Entry");
  };
  const openDetails = (record) => {
    setSelectedRecord(record);
    setError("");
    setNotice("");
    setTab("Details");
  };
  const returnToList = () => {
    resetDirty();
    setSelectedRecord(null);
    setTab("List");
  };
  const cancelEntry = () => requestCancel(returnToList);

  const makePayload = () => ({
    poSeries: form.poSeries,
    poDate: form.poDate,
    supplierCode: form.supplierCode,
    companyCode: form.companyCode,
    godownCode: form.godownCode,
    expectedDeliveryDate: form.expectedDeliveryDate,
    supplierReference: form.supplierReference,
    narration: form.narration,
    lines: lines.filter(line => line.productCode || line.productSearch || line.batchNo || line.orderedQuantity || line.freeQuantity || line.purchaseRate).map((line) => ({
      productId: line.productId,
      productCode: line.productCode,
      productName: line.productName,
      productSearch: `${line.productCode || ""} - ${line.productName || ""}`.trim(),
      batchNo: line.batchNo,
      batchId: line.batchId,
      mfgDate: line.mfgDate,
      expiryDate: line.expiryDate,
      unit: line.unit,
      pack: line.pack,
      mrp: line.mrp,
      orderedQuantity: line.orderedQuantity,
      freeQuantity: line.freeQuantity,
      purchaseRate: line.purchaseRate,
      discountPercent: line.discountPercent,
      gstRate: line.gstRate,
      estimatedAmount: purchaseOrderLineAmount(line),
    })),
  });
  const saveDraft = async (event, approveAfterSave = false) => {
    event.preventDefault();
    if (saving || lookupError) return;
    setSaving(true);
    setError("");
    setNotice("");
    try {
      const editing = Boolean(selectedRecord?._id);
      const result = editing
        ? await readApiResponse(await authenticatedFetch(`${API_URL}/purchase-orders/${selectedRecord._id}`, {
          method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify(makePayload()),
        }), "Unable to save Purchase Order draft.")
        : await submitPurchaseOrderDraft({
          apiUrl: API_URL, fetch: authenticatedFetch, storage: localStorage,
          scope: [distributorId, firmId, form.supplierCode, form.companyCode, form.poSeries], body: makePayload(),
        });
      let savedRecord = result.record;
      setSelectedRecord(savedRecord);
      onSaved?.();
      if (approveAfterSave) {
        for (const action of ["submit", "approve"]) {
          const actionResponse = await authenticatedFetch(`${API_URL}/purchase-orders/${savedRecord._id}/${action}`, {
            method: "POST", headers: { "Content-Type": "application/json" }, body: "{}",
          });
          const actionResult = await readApiResponse(actionResponse, `Purchase Order saved, but ${action} failed.`);
          savedRecord = actionResult.record;
          setSelectedRecord(savedRecord);
        }
      }
      setSelectedRecord(savedRecord);
      setNotice(approveAfterSave ? "Purchase Order saved and approved." : editing ? "Purchase Order draft updated." : "Purchase Order draft saved.");
      resetDirty();
      setRefreshVersion((current) => current + 1);
      setTab("Details");
    } catch (saveError) {
      setError(saveError.message || "Unable to save Purchase Order draft.");
    } finally {
      setSaving(false);
    }
  };
  const performAction = async (action, reason) => {
    if (!selectedRecord?._id || actionBusy) return;
    setActionBusy(true);
    setError("");
    setNotice("");
    try {
      const response = await authenticatedFetch(`${API_URL}/purchase-orders/${selectedRecord._id}/${action}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(reason ? { reason } : {}),
      });
      const result = await readApiResponse(response, `Unable to ${action} Purchase Order.`);
      setSelectedRecord(result.record);
      setNotice(`Purchase Order ${action === "submit" ? "submitted for approval" : `${action}d`}.`);
      setRefreshVersion((current) => current + 1);
    } catch (actionError) {
      setError(actionError.message || `Unable to ${action} Purchase Order.`);
    } finally {
      setActionBusy(false);
    }
  };
  const handleReject = () => {
    const reason = window.prompt("Enter a reason for rejecting this Purchase Order.");
    if (reason === null) return;
    if (!reason.trim()) {
      setError("A rejection reason is required.");
      return;
    }
    void performAction("reject", reason.trim());
  };
  const handleCancelOrder = async () => {
    if (await appConfirm({ title: "Cancel Purchase Order", message: "Cancel this Purchase Order? This cannot be undone." })) void performAction("cancel");
  };
  const handleCloseOrder = async () => {
    if (await appConfirm({ title: "Close Purchase Order", message: "Close the remaining Purchase Order quantities?" })) void performAction("close");
  };
  const refreshPage = (nextPage) => setPage(Math.max(1, nextPage));
  const isExpired = (record) => isPurchaseOrderExpired(record?.expectedDeliveryDate, businessDateIST());

  const listRows = purchaseOrderRecords.map((record) => {
    const ordered = (record.lines || []).reduce((sum, line) => sum + Number(line.orderedQuantity || 0), 0);
    const orderedFree = (record.lines || []).reduce((sum, line) => sum + Number(line.freeQuantity || 0), 0);
    const converted = (record.lines || []).reduce((sum, line) => sum + Number(line.convertedPaidQuantity ?? line.convertedQuantity ?? 0) / Number(line.unitFactor || 1), 0);
    const convertedFree = (record.lines || []).reduce((sum, line) => sum + Number(line.convertedFreeQuantity || 0) / Number(line.unitFactor || 1), 0);
    const pending = Math.max(0, ordered - converted);
    const pendingFree = Math.max(0, orderedFree - convertedFree);
    const amount = (record.lines || []).reduce((sum, line) => sum + Number(line.estimatedAmount || purchaseOrderLineAmount(line)), 0);
    return [
      purchaseOrderReference(record),
      record.poDate || "",
      record.supplierName || "",
      record.companyName || "",
      record.godownName || "",
      record.supplierReference || "",
      record.expectedDeliveryDate
        ? `${record.expectedDeliveryDate}${isExpired(record) ? " · Expired" : ""}`
        : "",
      String(ordered),
      String(orderedFree),
      String(converted),
      String(convertedFree),
      String(pending),
      String(pendingFree),
      purchaseOrderCurrency(amount),
      record.approvalStatus || "",
      record.fulfillmentStatus || "",
    ];
  });
  const poProductSearchRows = poProductResults.flatMap((product) => {
    const mrpOptions = product.mrpOptions || [];
    const batchOptions = product.batchOptions || [];
    const rows = batchOptions.map(batch => ({
      ...product,
      ...batch,
      productId: product.productId,
      productCode: product.productCode,
      productName: product.productName,
      basicUnit: product.basicUnit,
      gst: product.gst,
      purchaseRate: batch.purchaseRate ?? product.purchaseRate,
      mrpOptions,
      batchOptions,
    }));
    const representedMrps = new Set(rows.map(row => Number(row.mrp)));
    mrpOptions.forEach(mrp => {
      if (!representedMrps.has(Number(mrp))) rows.push({
        ...product,
        batchId: "",
        batchNo: "",
        mrp,
        stockQty: 0,
      });
    });
    if (!rows.length) rows.push({ ...product, batchId: "", batchNo: "", mrp: null, stockQty: null });
    return rows;
  });
  const poEligibleBatches = (line) => (line?.batchOptions || []).filter((batch) =>
    Number.isFinite(Number(batch.mrp)) && Number(batch.mrp) > 0 &&
    String(batch.godownCode || form.godownCode) === String(form.godownCode)
  );
  const openBatchPicker = async (line, tab = "existing") => {
    setBatchModal({ open: true, rowKey: line.rowKey, tab });
    if (line.batchOptions?.length || line.mrpOptions?.length) return;
    try {
      const products = await fetchPurchaseOrderProducts({
        supplierCode: form.supplierCode,
        companyCode: form.companyCode,
        godownCode: form.godownCode,
        q: line.productCode,
      });
      const product = products.find(item => item.productCode === line.productCode);
      if (!product) throw new Error(`Product ${line.productCode} is no longer available for the selected Company and Godown.`);
      setLines(current => current.map(item => item.rowKey === line.rowKey ? {
        ...item,
        productId: product.productId,
        mrpOptions: product.mrpOptions || [],
        batchOptions: product.batchOptions || [],
      } : item));
      if (!product.mrpOptions?.length) {
        setError("No valid MRP is configured for this product. Please configure its MRP through the authorized master-data workflow before continuing.");
      }
    } catch (batchError) {
      setError(batchError.message || "Unable to load batches for this product.");
    }
  };
  const openNewBatchReference = (rowKey) => {
    const line = lines.find(item => item.rowKey === rowKey);
    if (!line?.mrpOptions?.length) {
      setError("No valid MRP is configured for this product. Please configure its MRP through the authorized master-data workflow before continuing.");
      return;
    }
    setProspectiveBatch({
      batchNo: "",
      mfgDate: line.mfgDate || "",
      expDate: line.expiryDate || "",
      mrp: line.mrp || "",
      purchaseRate: line.purchaseRate || "",
    });
    setBatchModal({ open: true, rowKey, tab: "new" });
  };
  const selectExistingBatch = (rowKey, batch) => {
    setLines(current => current.map(line => line.rowKey === rowKey ? {
      ...line,
      batchId: String(batch.batchId || batch._id || ""),
      batchNo: String(batch.batchNo || "."),
      mfgDate: String(batch.mfgDate || ""),
      expiryDate: String(batch.expiryDate || ""),
      mrp: String(batch.mrp),
      purchaseRate: batch.purchaseRate === null || batch.purchaseRate === undefined ? line.purchaseRate : String(batch.purchaseRate),
      pack: batch.boxPack === null || batch.boxPack === undefined ? line.pack : String(batch.boxPack),
    } : line));
    setBatchModal(current => ({ ...current, open: false }));
    setError("");
  };
  const useNewBatchReference = (rowKey) => {
    const line = lines.find(item => item.rowKey === rowKey);
    const batchNo = String(prospectiveBatch.batchNo || "").trim();
    const mrp = Number(prospectiveBatch.mrp);
    const validMfg = prospectiveBatch.mfgDate ? /^\d{4}-\d{2}-\d{2}$/.test(prospectiveBatch.mfgDate) : true;
    const validExpiry = prospectiveBatch.expDate ? /^\d{4}-\d{2}-\d{2}$/.test(prospectiveBatch.expDate) : true;
    if (!batchNo || !Number.isFinite(mrp) || mrp <= 0 ||
        !line?.mrpOptions?.some(value => Math.abs(Number(value) - mrp) < 0.000001)) {
      setError("Enter a batch reference and select an MRP configured for this product.");
      return;
    }
    if (!validMfg || !validExpiry || (prospectiveBatch.mfgDate && prospectiveBatch.expDate && prospectiveBatch.mfgDate > prospectiveBatch.expDate)) {
      setError("Enter valid Manufacturing and Expiry dates; Expiry cannot be before Manufacturing.");
      return;
    }
    setLines(current => current.map(item => item.rowKey === rowKey ? {
      ...item,
      batchId: "",
      batchNo,
      mfgDate: prospectiveBatch.mfgDate,
      expiryDate: prospectiveBatch.expDate,
      mrp: String(mrp),
      purchaseRate: prospectiveBatch.purchaseRate === "" ? item.purchaseRate : prospectiveBatch.purchaseRate,
    } : item));
    setBatchModal(current => ({ ...current, open: false }));
    setError("");
  };
  const orderQuantity = lines.reduce((sum, line) => sum + Number(line.orderedQuantity || 0), 0);
  const freeQuantity = lines.reduce((sum, line) => sum + Number(line.freeQuantity || 0), 0);
  const grossAmount = lines.reduce((sum, line) => sum + Number(line.orderedQuantity || 0) * Number(line.purchaseRate || 0), 0);
  const discountAmount = lines.reduce((sum, line) => sum + Number(line.orderedQuantity || 0) * Number(line.purchaseRate || 0) * Number(line.discountPercent || 0) / 100, 0);
  const taxableAmount = grossAmount - discountAmount;
  const gstAmount = lines.reduce((sum, line) => {
    const taxable = Number(line.orderedQuantity || 0) * Number(line.purchaseRate || 0) * (1 - Number(line.discountPercent || 0) / 100);
    return sum + taxable * Number(line.gstRate || 0) / 100;
  }, 0);
  const canEdit = selectedRecord && ["Draft", "Rejected"].includes(selectedRecord.approvalStatus);
  const selectedOrderLines = selectedRecord?.lines || [];
  const totalPages = Math.max(1, Number(pagination.totalPages || 0));
  const activeBatchLine = lines.find(line => line.rowKey === batchModal.rowKey) || null;
  const activeBatchOptions = poEligibleBatches(activeBatchLine);
  const validProspectiveMrp = Number.isFinite(Number(prospectiveBatch.mrp)) &&
    activeBatchLine?.mrpOptions?.some(value => Math.abs(Number(value) - Number(prospectiveBatch.mrp)) < 0.000001);
  const validProspectiveDates = (!prospectiveBatch.mfgDate || /^\d{4}-\d{2}-\d{2}$/.test(prospectiveBatch.mfgDate)) &&
    (!prospectiveBatch.expDate || /^\d{4}-\d{2}-\d{2}$/.test(prospectiveBatch.expDate)) &&
    !(prospectiveBatch.mfgDate && prospectiveBatch.expDate && prospectiveBatch.mfgDate > prospectiveBatch.expDate);

  return (
    <div className={`native-preview-page ${tab === "Entry" ? "purchase-preview-page" : "erp-transaction-list-page"} sales-invoice-modern`} onChangeCapture={() => { if (tab === "Entry") markDirty(); }} onClickCapture={(event) => { if (tab === "Entry" && event.target.closest(".billing-toolbar-button, .btn-delete")) markDirty(); }}>
      {exitDialog}
    {(error || lookupError) && <div className="native-preview-notice" role="alert">{error || lookupError}{lookupError && <button type="button" className="native-btn secondary" onClick={() => setLookupVersion((current) => current + 1)}>Retry master lookup</button>}</div>}
      {notice && <div className="native-preview-notice" role="status">{notice}</div>}
      {tab === "List" && (
        <>
          <PageHeader eyebrow="Manage supplier orders" title="Purchase Order List" badges={[{ label: "Orders", value: pagination.totalRecords }]} actions={<button type="button" className="native-btn primary" onClick={startNew}><Plus size={14}/>New Purchase Order</button>}/>
          <SearchFilterToolbar filters={filters} placeholder="Search PO number, supplier or reference" onSearchChange={() => setPage(1)}>
            <Field label="From Date" value={filters.draft.fromDate} type="date" onChange={(value) => { filters.update("fromDate", value); setPage(1); }}/>
            <Field label="To Date" value={filters.draft.toDate} type="date" onChange={(value) => { filters.update("toDate", value); setPage(1); }}/>
            <label className="native-field"><span>Supplier</span><select value={filters.draft.supplier} onChange={(event) => { filters.update("supplier", event.target.value); setPage(1); }}><option value="All">All</option>{lookups.suppliers.map((supplier) => <option key={supplier.accountCode} value={supplier.accountCode}>{supplier.accountName} ({supplier.accountCode})</option>)}</select></label>
            <label className="native-field"><span>Company</span><select value={filters.draft.company} onChange={(event) => { filters.update("company", event.target.value); setPage(1); }}><option value="All">All</option>{lookups.companies.map((company) => <option key={company.companyCode} value={company.companyCode}>{company.companyName}</option>)}</select></label>
            <label className="native-field"><span>Godown</span><select value={filters.draft.godown} onChange={(event) => { filters.update("godown", event.target.value); setPage(1); }}><option value="All">All</option>{lookups.godowns.map((godown) => <option key={godown.godownCode} value={godown.godownCode}>{godown.godownName}</option>)}</select></label>
            <Field label="Approval" value={filters.draft.approval} options={["All", "Draft", "Pending Approval", "Approved", "Rejected", "Cancelled"]} onChange={(value) => { filters.update("approval", value); setPage(1); }}/>
            <Field label="Fulfillment" value={filters.draft.fulfillment} options={["All", "Not Purchased", "Partially Purchased", "Fully Purchased", "Closed", "Cancelled"]} onChange={(value) => { filters.update("fulfillment", value); setPage(1); }}/>
          </SearchFilterToolbar>
          {poLoading && <div role="status">Loading Purchase Orders…</div>}
          <NativeGrid title="Purchase Orders" columns={["PO Number","PO Date","Supplier","Company","Godown","Reference","Expected Delivery / Expiry","Ordered Paid","Ordered Free","Purchased Paid","Purchased Free","Pending Paid","Pending Free","PO Amount","Approval","Fulfillment"]} rows={listRows} actions onView={(index) => openDetails(purchaseOrderRecords[index])} onEdit={(index) => openEdit(purchaseOrderRecords[index])}/>
          <div className="native-grid-footer ts-grid-footer">
            <div>Showing <strong>{pagination.totalRecords ? (page - 1) * pageSize + 1 : 0}</strong> to <strong>{Math.min(page * pageSize, pagination.totalRecords)}</strong> of <strong>{pagination.totalRecords}</strong> entries</div>
            <div className="native-pagination-wrap">
              <select aria-label="Rows per page" value={pageSize} onChange={(event) => { setPageSize(Number(event.target.value)); setPage(1); }}>
                {[10, 25, 50, 100].map((size) => <option key={size} value={size}>{size}</option>)}
              </select>
              <div className="native-pagination ts-pagination">
                <button type="button" title="Previous page" aria-label="Previous page" disabled={page <= 1 || poLoading} onClick={() => refreshPage(page - 1)}><ChevronLeft size={15}/></button>
                <span aria-live="polite">Page {page} of {totalPages}</span>
                <button type="button" title="Next page" aria-label="Next page" disabled={page >= totalPages || poLoading} onClick={() => refreshPage(page + 1)}><ChevronRight size={15}/></button>
              </div>
            </div>
          </div>
        </>
      )}
      {tab === "Entry" && form && (
        <div className="purchase-billing-page purchase-invoice-compact native-feature-preview">
          <form className="purchase-billing-card" onSubmit={saveDraft}>
            <header className="purchase-billing-header">
              <div className="purchase-billing-title-wrap"><h2>Purchase Order</h2><span className="purchase-billing-badge">{selectedRecord ? "Draft" : "New"}</span></div>
              <div className="purchase-billing-header-actions">
                <button type="submit" className="purchase-header-btn purchase-header-save-invoice" disabled={saving || lookupLoading || Boolean(lookupError)}><Save size={14}/>{saving ? "Saving…" : selectedRecord ? "Update Draft" : "Save Draft"}</button>
                <button type="button" className="purchase-header-btn purchase-header-save-invoice" disabled={saving || lookupLoading || Boolean(lookupError)} onClick={(event) => { if (event.currentTarget.form?.reportValidity()) void saveDraft(event, true); }}>Save &amp; Approve</button>
                <button type="button" className="erp-form-cancel-button" onClick={cancelEntry}><X size={14}/>Cancel</button>
              </div>
            </header>
            {lookupLoading && <div role="status">Loading supplier, company, godown and product masters…</div>}
            <section className="purchase-billing-section purchase-header-section">
              <div className="purchase-section-heading"><div className="purchase-section-title"><span className="purchase-section-dot"/><h3>Purchase Order Header</h3></div></div>
              <div className="purchase-header-grid">
                <div className="labeled-input"><label>PO Number</label><input className="erp-input" value={selectedRecord ? purchaseOrderReference(selectedRecord) : `${form.poSeries}/Assigned on save`} readOnly aria-label="Combined Purchase Order number"/></div>
                <div className="labeled-input"><label>PO Date *</label><input className="erp-input" type="date" value={form.poDate} onChange={(event) => updateForm("poDate", event.target.value)} required/></div>
                <div className="labeled-input"><label>Supplier *</label><select className="erp-select" value={form.supplierCode} onChange={(event) => updateForm("supplierCode", event.target.value)} required disabled={lookupLoading || Boolean(selectedRecord)}><option value="">Select supplier</option>{lookups.suppliers.map((supplier) => <option key={supplier.accountCode} value={supplier.accountCode}>{supplier.accountName} ({supplier.accountCode})</option>)}</select></div>
                <div className="labeled-input"><label>Company *</label><select className="erp-select" value={form.companyCode} onChange={(event) => updateForm("companyCode", event.target.value)} required disabled={lookupLoading || Boolean(selectedRecord)}><option value="">Select company</option>{lookups.companies.map((company) => <option key={company.companyCode} value={company.companyCode}>{company.companyName}</option>)}</select></div>
                <div className="labeled-input"><label>Godown *</label><select className="erp-select" value={form.godownCode} onChange={(event) => updateForm("godownCode", event.target.value)} required disabled={lookupLoading || Boolean(selectedRecord)}><option value="">Select godown</option>{lookups.godowns.map((godown) => <option key={godown.godownCode} value={godown.godownCode}>{godown.godownName}</option>)}</select></div>
                <div className="labeled-input"><label>Expected Delivery / Expiry</label><input className="erp-input" type="date" value={form.expectedDeliveryDate} onChange={(event) => updateForm("expectedDeliveryDate", event.target.value)}/></div>
                <div className="labeled-input"><label>Supplier Reference</label><input className="erp-input" value={form.supplierReference} onChange={(event) => updateForm("supplierReference", event.target.value)}/></div>
                <div className="labeled-input" style={{gridColumn:"span 2"}}><label>Narration</label><input className="erp-input" placeholder="Narration" value={form.narration} onChange={(event) => updateForm("narration", event.target.value)}/></div>
              </div>
            </section>
            <section className="purchase-billing-section purchase-product-section">
              <div className="billing-section-heading billing-product-heading">
                <div className="billing-product-toolbar"><div className="billing-section-title"><span className="billing-section-dot"/><h3>Product Entry</h3></div><button type="button" className="billing-toolbar-button" onClick={addLine} disabled={lookupLoading}><Plus size={14}/>Add Row</button></div>
              </div>
              <div className="product-entry-container purchase-product-scroll"><div className="erp-table-container purchase-table-width">
                <table className="product-entry-table purchase-product-table po-product-table">
                  <thead><tr>{["Sr.","Product (Code - Name)","Batch","Unit","Order Qty","Free Qty","MRP","Purchase Rate","Gross","Discount %","Taxable","GST %","Net","Action"].map((column) => <th className={column === "Action" ? "po-action-column" : undefined} key={column}>{column}</th>)}</tr></thead>
                  <tbody>{lines.map((line, index) => (
                    <tr key={line.rowKey}>
                      <td>{index + 1}</td>
                      <td>
                        <input data-testid={`po-product-search-${index}`} aria-label={`Search product row ${index + 1}`} className="erp-input po-product-search" value={line.productSearch ?? (`${line.productCode || ""}${line.productName ? ` - ${line.productName}` : ""}`)} placeholder={form.supplierCode && form.companyCode && form.godownCode ? "Search product code or name" : "Select supplier, company and godown first"} disabled={lookupLoading || saving || !form.supplierCode || !form.companyCode || !form.godownCode}
                          onFocus={(event) => {
                            const rect = event.currentTarget.getBoundingClientRect();
                            void searchPurchaseOrderProducts(line.rowKey, event.currentTarget.value, rect);
                          }}
                          onChange={(event) => {
                            const rect = event.currentTarget.getBoundingClientRect();
                            const value = event.target.value;
                            const selectedLabel = `${line.productCode || ""}${line.productName ? ` - ${line.productName}` : ""}`;
                            setLines((current) => current.map((item) => {
                              if (item.rowKey !== line.rowKey) return item;
                              if (item.productCode && value !== selectedLabel) {
                                return {
                                  ...item,
                                  ...newPurchaseOrderLine(item.rowKey),
                                  productSearch: value,
                                  orderedQuantity: item.orderedQuantity,
                                  freeQuantity: item.freeQuantity,
                                  discountPercent: item.discountPercent,
                                };
                              }
                              return { ...item, productSearch: value };
                            }));
                            void searchPurchaseOrderProducts(line.rowKey, value, rect);
                          }}
                          onKeyDown={(event) => {
                            if (event.key === "ArrowDown" || event.key === "ArrowUp") {
                              event.preventDefault();
                              setPoProductDropdown((current) => ({ ...current, index: event.key === "ArrowDown" ? (current.index + 1) % Math.max(poProductSearchRows.length, 1) : (current.index - 1 + Math.max(poProductSearchRows.length, 1)) % Math.max(poProductSearchRows.length, 1) }));
                            } else if (event.key === "Enter" && poProductSearchRows.length) {
                              event.preventDefault();
                              choosePurchaseOrderProduct(line.rowKey, poProductSearchRows[Math.max(0, Math.min(poProductDropdown.index, poProductSearchRows.length - 1))]);
                            } else if (event.key === "Escape") setPoProductDropdown((current) => ({ ...current, rowKey: null }));
                          }}/>
                      </td>
                      <td><button type="button" className="po-batch-picker" disabled={!line.productCode || saving} onClick={() => void openBatchPicker(line)}>{line.batchNo || "Select"}</button></td>
                      <td><select className="erp-select" aria-label={`Order unit row ${index + 1}`} title={line.pack ? `BoxPack ${line.pack}` : undefined} value={line.unit || "PCS"} onChange={(event) => updateLine(line.rowKey, "unit", event.target.value)}>{[...new Set([line.unit || "PCS", "PCS", "BOX", "BAG", "KG", "INBOX", "INNER", "CASE"])].map((unit) => <option key={unit} value={unit}>{unit}</option>)}</select></td>
                      <td><input className="erp-input" aria-label={`Order quantity row ${index + 1}`} type="number" min="0.0001" step="any" value={line.orderedQuantity} onChange={(event) => updateLine(line.rowKey, "orderedQuantity", event.target.value)} required/></td>
                      <td><input className="erp-input" aria-label={`Free quantity row ${index + 1}`} type="number" min="0" step="any" value={line.freeQuantity} onChange={(event) => updateLine(line.rowKey, "freeQuantity", event.target.value)}/></td>
                      <td>{line.batchId || line.mrpOptions.length <= 1
                        ? <span className="po-mrp-value">{Number(line.mrp) > 0 ? purchaseOrderCurrency(line.mrp) : "—"}</span>
                        : <select data-testid={`po-mrp-${index}`} aria-label={`Select MRP row ${index + 1}`} className="erp-select" value={line.mrp} onChange={(event) => updateLine(line.rowKey, "mrp", event.target.value)}>
                          <option value="">Select MRP</option>{line.mrpOptions.map(mrp => <option key={mrp} value={mrp}>{purchaseOrderCurrency(mrp)}</option>)}
                        </select>}</td>
                      <td><input className="erp-input" aria-label={`Purchase rate row ${index + 1}`} type="number" min="0" step="any" value={line.purchaseRate} onChange={(event) => updateLine(line.rowKey, "purchaseRate", event.target.value)} required/></td>
                      <td>{purchaseOrderCurrency(Number(line.orderedQuantity || 0) * Number(line.purchaseRate || 0))}</td>
                      <td><input className="erp-input" aria-label={`Discount row ${index + 1}`} type="number" min="0" max="100" step="0.01" value={line.discountPercent} onChange={(event) => updateLine(line.rowKey, "discountPercent", event.target.value)}/></td>
                      <td>{purchaseOrderCurrency(Number(line.orderedQuantity || 0) * Number(line.purchaseRate || 0) * (1 - Number(line.discountPercent || 0) / 100))}</td>
                      <td><input className="erp-input" aria-label={`GST row ${index + 1}`} type="number" min="0" max="100" step="0.01" value={line.gstRate} onChange={(event) => updateLine(line.rowKey, "gstRate", event.target.value)}/></td>
                      <td>{purchaseOrderCurrency(purchaseOrderLineAmount(line))}</td>
                      <td className="po-action-column"><button type="button" className="btn-delete" title="Remove" aria-label={`Remove row ${index + 1}`} onClick={() => setLines((current) => current.filter((item) => item.rowKey !== line.rowKey))}><Trash2 size={14}/></button></td>
                    </tr>
                  ))}</tbody>
                </table>
              </div></div>
            </section>
            <section className="purchase-billing-section purchase-summary-section">
              <div className="purchase-summary-heading"><div className="purchase-section-title"><span className="purchase-section-dot"/><h3>Purchase Order Summary</h3></div><span className="entry-summary-net">Net Amount: <strong>{purchaseOrderCurrency(grossAmount - discountAmount + gstAmount)}</strong></span></div>
              <div className="summary-bar purchase-summary-grid"><div>Order Quantity: <span className="amount">{orderQuantity}</span></div><div>Free Quantity: <span className="amount">{freeQuantity}</span></div><div>Gross Amount: <span className="amount">{purchaseOrderCurrency(grossAmount)}</span></div><div>Discount: <span className="amount">-{purchaseOrderCurrency(discountAmount)}</span></div><div>Taxable Amount: <span className="amount">{purchaseOrderCurrency(taxableAmount)}</span></div><div>GST Amount: <span className="amount">{purchaseOrderCurrency(gstAmount)}</span></div></div>
            </section>
          </form>
        </div>
      )}
      {tab === "Entry" && poProductDropdown.rowKey !== null && createPortal(
        <div className="po-inline-product-dropdown" role="listbox" aria-busy={poProductSearchLoading} style={{ top: poProductDropdown.top, left: poProductDropdown.left, width: poProductDropdown.width, maxHeight: poProductDropdown.maxHeight }}>
          <div className="po-inline-product-header"><span>Product Code</span><span>Product Name</span><span>Batch</span><span>MRP</span><span>Purchase Rate</span><span>Stock</span></div>
          {poProductSearchLoading && <div className="po-inline-empty" role="status">Searching authorized products…</div>}
          {!poProductSearchLoading && poProductSearchError && <div className="po-inline-empty" role="alert">{poProductSearchError}</div>}
          {!poProductSearchLoading && !poProductSearchError && poProductSearchRows.map((product, index) => (
            <button type="button" role="option" aria-selected={index === poProductDropdown.index} key={`${product.productCode}|${product.batchNo}|${product.mrp ?? "missing"}|${index}`} className={index === poProductDropdown.index ? "selected" : ""} onMouseDown={(event) => { event.preventDefault(); choosePurchaseOrderProduct(poProductDropdown.rowKey, product); }}>
              <span>{product.productCode}</span>
              <span>{product.productName}</span>
              <span>{product.batchNo || "—"}</span>
              <span>{Number(product.mrp) > 0 ? purchaseOrderCurrency(product.mrp) : "Not configured"}</span>
              <span>{product.purchaseRate === null || product.purchaseRate === undefined ? "—" : purchaseOrderCurrency(product.purchaseRate)}</span>
              <span>{product.stockQty === null || product.stockQty === undefined ? "—" : Number(product.stockQty).toLocaleString("en-IN")}</span>
            </button>
          ))}
          {!poProductSearchLoading && !poProductSearchError && !poProductSearchRows.length && <div className="po-inline-empty">No matching products.</div>}
        </div>,
        document.body,
      )}
      {tab === "Entry" && batchModal.open && (
        <div className="po-batch-backdrop" role="presentation" onMouseDown={(event) => { if (event.target === event.currentTarget) setBatchModal((current) => ({ ...current, open: false })); }} onKeyDown={(event) => { if (event.key === "Escape") setBatchModal((current) => ({ ...current, open: false })); }}>
          <div className="po-purchase-batch-modal" role="dialog" aria-modal="true" aria-label="Batch Details">
            <div className="po-batch-modal-header"><h2>Batch Details — {activeBatchLine?.productName || activeBatchLine?.productCode || ""}</h2><button type="button" aria-label="Close Batch Details" onClick={() => setBatchModal((current) => ({ ...current, open: false }))}><X size={16}/></button></div>
            <div className="po-batch-tabs">
              <button type="button" className={batchModal.tab === "existing" ? "active" : ""} onClick={() => setBatchModal((current) => ({ ...current, tab: "existing" }))}>Existing Batch</button>
              <button type="button" className={batchModal.tab === "new" ? "active" : ""} onClick={() => openNewBatchReference(batchModal.rowKey)}>New Batch</button>
            </div>
            {batchModal.tab === "existing" ? (
              <>
                <div className="po-batch-table-wrap">
                  {activeBatchOptions.length ? (
                    <table><thead><tr>{["Sr. No.","Batch","MRP","Manufacturing Date","Expiry Date","Stock","Sales Rate","Purchase Rate","Box Pack"].map((column) => <th key={column}>{column}</th>)}</tr></thead><tbody>
                      {activeBatchOptions.map((batch, index) => (
                        <tr key={`${batch.batchId || batch.batchNo}-${batch.mrp}-${index}`} tabIndex={0} role="button" aria-label={`Select batch ${batch.batchNo}, MRP ${batch.mrp}`} className={activeBatchLine?.batchId === String(batch.batchId || batch._id) ? "selected" : ""} onClick={() => selectExistingBatch(batchModal.rowKey, batch)} onKeyDown={(event) => { if (event.key === "Enter" || event.key === " ") { event.preventDefault(); selectExistingBatch(batchModal.rowKey, batch); } }}>
                          <td>{index + 1}</td><td>{batch.batchNo || "—"}</td><td>{purchaseOrderCurrency(batch.mrp)}</td><td>{batch.mfgDate || "—"}</td><td>{batch.expiryDate || "—"}</td><td>{Number(batch.stockQty || 0).toLocaleString("en-IN")}</td><td>{batch.salesRate === null || batch.salesRate === undefined ? "—" : purchaseOrderCurrency(batch.salesRate)}</td><td>{batch.purchaseRate === null || batch.purchaseRate === undefined ? "—" : purchaseOrderCurrency(batch.purchaseRate)}</td><td>{batch.boxPack ?? "—"}</td>
                        </tr>
                      ))}
                    </tbody></table>
                  ) : <div className="po-batch-empty">No existing batch found for this product and godown. Select New Batch to enter a reference using a configured MRP.</div>}
                </div>
                <div className="po-batch-footer"><span>Total Batches: {activeBatchOptions.length}</span><button type="button" className="native-btn secondary" onClick={() => setBatchModal((current) => ({ ...current, open: false }))}>Cancel</button></div>
              </>
            ) : (
              <div className="po-prospective-batch">
                <p>Proposed reference only; this does not create an inventory batch.</p>
                <label>Batch Number<input className="erp-input" value={prospectiveBatch.batchNo} onChange={(event) => setProspectiveBatch((current) => ({ ...current, batchNo: event.target.value }))}/></label>
                <label>MRP Selection<select className="erp-select" value={prospectiveBatch.mrp} onChange={(event) => setProspectiveBatch((current) => ({ ...current, mrp: event.target.value }))}><option value="">Select configured MRP</option>{(activeBatchLine?.mrpOptions || []).map(mrp => <option key={mrp} value={mrp}>{purchaseOrderCurrency(mrp)}</option>)}</select></label>
                <label>Manufacturing Date<input className="erp-input" type="date" value={prospectiveBatch.mfgDate} onChange={(event) => setProspectiveBatch((current) => ({ ...current, mfgDate: event.target.value }))}/></label>
                <label>Expiry Date<input className="erp-input" type="date" value={prospectiveBatch.expDate} onChange={(event) => setProspectiveBatch((current) => ({ ...current, expDate: event.target.value }))}/></label>
                <label>Purchase Rate<input className="erp-input" type="number" min="0" step="any" value={prospectiveBatch.purchaseRate} onChange={(event) => setProspectiveBatch((current) => ({ ...current, purchaseRate: event.target.value }))}/></label>
                <div className="po-batch-footer"><span/>
                  <button type="button" className="native-btn primary" disabled={!String(prospectiveBatch.batchNo || "").trim() || !validProspectiveMrp || !validProspectiveDates} onClick={() => useNewBatchReference(batchModal.rowKey)}>Use Reference</button>
                  <button type="button" className="native-btn secondary" onClick={() => setBatchModal((current) => ({ ...current, open: false }))}>Cancel</button>
                </div>
              </div>
            )}
          </div>
        </div>
      )}
      {tab === "Details" && selectedRecord && (
        <>
          <PageHeader
            eyebrow="Purchase Orders / List"
            title={purchaseOrderReference(selectedRecord)}
            actions={
              <>
                {canPrint && (
                  <button
                    type="button"
                    className="native-btn secondary"
                    disabled={outputBusy}
                    onClick={() => void printPurchaseOrder(selectedRecord)}
                  >
                    <Printer size={14}/>Print PO
                  </button>
                )}
                {canExport && (
                  <>
                    <button
                      type="button"
                      className="native-btn secondary"
                      disabled={outputBusy}
                      onClick={() => void exportPurchaseOrder(selectedRecord, "Excel")}
                    >
                      Export Excel
                    </button>
                    <button
                      type="button"
                      className="native-btn secondary"
                      disabled={outputBusy}
                      onClick={() => void exportPurchaseOrder(selectedRecord, "PDF")}
                    >
                      Export PDF
                    </button>
                  </>
                )}
                <button type="button" className="native-btn secondary" onClick={returnToList}>
                  Back to List
                </button>
                {canEdit && (
                  <button type="button" className="native-btn secondary" onClick={() => openEdit(selectedRecord)}>
                    <Pencil size={14}/>Edit
                  </button>
                )}
              </>
            }
          />
          <Summary items={[
            {label:"PO Date",value:selectedRecord.poDate},
            {label:"Supplier",value:selectedRecord.supplierName},
            {label:"Company / Godown",value:`${selectedRecord.companyName} / ${selectedRecord.godownName}`},
            {label:"Expected Delivery / Expiry",value:selectedRecord.expectedDeliveryDate
              ? `${selectedRecord.expectedDeliveryDate}${isExpired(selectedRecord) ? " · Expired" : ""}`
              : "—"},
            {label:"PO Amount",value:purchaseOrderCurrency((selectedRecord.lines || []).reduce((sum, line) => sum + Number(line.estimatedAmount || purchaseOrderLineAmount(line)), 0))},
            {label:"Approval / Fulfillment",value:`${selectedRecord.approvalStatus} / ${selectedRecord.fulfillmentStatus}`},
          ]}/>
          <NativeGrid title="Purchase Order Lines" columns={["Product Code","Product","Unit","Pack","Stock Units / Order Unit","Batch Reference","MRP","Ordered Paid","Ordered Free","Purchased Paid","Purchased Free","Pending Paid","Pending Free","Purchase Rate","Discount %","GST %","Amount"]} rows={selectedOrderLines.map((line) => { const factor = Number(line.unitFactor || 1); const paid = Number(line.convertedPaidQuantity ?? line.convertedQuantity ?? 0) / factor; const free = Number(line.convertedFreeQuantity || 0) / factor; return [line.productCode,line.productName,line.unit,line.pack,factor,line.batchNo || "",line.mrp,line.orderedQuantity,line.freeQuantity,paid,free,Math.max(0,Number(line.orderedQuantity || 0)-paid),Math.max(0,Number(line.freeQuantity || 0)-free),line.purchaseRate,`${line.discountPercent || 0}%`,`${line.gstRate || 0}%`,purchaseOrderCurrency(line.estimatedAmount || purchaseOrderLineAmount(line))]; })}/>
          <div className="purchase-footer-actions native-feature-footer">
            <div>
              {selectedRecord.approvalStatus === "Draft" || selectedRecord.approvalStatus === "Rejected" ? <button type="button" className="native-btn primary" disabled={actionBusy} onClick={() => void performAction("submit")}><Save size={14}/>Submit for Approval</button> : null}
              {selectedRecord.approvalStatus === "Pending Approval" ? <><button type="button" className="native-btn primary" disabled={actionBusy} onClick={() => void performAction("approve")}>Approve</button><button type="button" className="native-btn secondary" disabled={actionBusy} onClick={handleReject}>Reject</button></> : null}
              {!["Cancelled", "Closed"].includes(selectedRecord.fulfillmentStatus) && selectedRecord.approvalStatus !== "Cancelled" ? <button type="button" className="native-btn secondary" disabled={actionBusy} onClick={handleCancelOrder}>Cancel PO</button> : null}
              {selectedRecord.approvalStatus === "Approved" && !["Closed", "Cancelled"].includes(selectedRecord.fulfillmentStatus) ? <button type="button" className="native-btn secondary" disabled={actionBusy} onClick={handleCloseOrder}>Close PO</button> : null}
            </div>
          </div>
        </>
      )}
    </div>
  );
}

function GoodsReceiptNotePreview({ view, onConvertToPurchase }) {
  const [tab,setTab]=useState(view==="list"?"List":view==="approval"?"Details":"Entry");
  const [liveRecords,setLiveRecords]=useState([]);
  useEffect(() => {
    let active = true;
    authenticatedFetch(`${API_URL}/grns`)
      .then(async (response) => ({ response, body: await response.json().catch(() => ({})) }))
      .then(({ response, body }) => {
        if (active && response.ok && Array.isArray(body.records)) setLiveRecords(body.records);
      })
      .catch(() => {});
    return () => { active = false; };
  }, []);
  const { markDirty, resetDirty, requestCancel, dialog: exitDialog } = useFormExitGuard();
  const [selectedRecord,setSelectedRecord]=useState(null);
  const receiptRows=useEditableRows(goodsReceiptLines);
  const filters=usePreviewFilters(previewFilterDefaults.goodsReceipt,["fromDate","toDate"]);
  const previewRecords=[
    {id:"GRN-00482",date:"18-Dec-2026",supplier:"Apex Distributors",po:"PO-10041",invoice:"APX-44521",challan:"DC-88214",company:"Tata Consumer",godown:"Main Godown",received:"384",accepted:"382",damaged:"2",rejected:"0",approval:"Demo: Pending",stock:"Demo: Not posted",matching:"Demo: Not matched",lines:goodsReceiptLines},
  ];
  const grnRecords = liveRecords.length ? liveRecords.map((record) => ({
    id: String(record.grnNo || record._id),
    _id: String(record._id),
    date: record.receiptDate || "",
    supplier: record.supplierCode || "",
    po: String(record.poId || ""),
    invoice: "",
    challan: "",
    company: "",
    godown: "",
    received: "",
    accepted: "",
    damaged: "0",
    rejected: "0",
    approval: record.status || "Draft",
    stock: "Not posted",
    matching: "Not matched",
    lines: goodsReceiptLines,
  })) : previewRecords;
  const listRows=grnRecords.map((record)=>[
    record.id,record.date,record.supplier,record.po,`${record.company} / ${record.godown}`,record.received,record.accepted,`${record.damaged} / ${record.rejected}`,record.approval,record.stock,record.matching,
  ]);
  const filteredRows=listRows.filter((row)=>(
    isWithinPreviewDateRange(row[1],filters.applied.fromDate,filters.applied.toDate)
    && (filters.applied.supplier==="All"||row[2]===filters.applied.supplier)
    && (filters.applied.approval==="All"||row[8].replace(/^Demo:\s*/,"")===filters.applied.approval)
    && (filters.applied.match==="All"||row[10].replace(/^Demo:\s*/,"")===filters.applied.match)
    && `${row.join(" ")} ${grnRecords.find((record)=>record.id===row[0])?.invoice||""} ${grnRecords.find((record)=>record.id===row[0])?.challan||""}`.toLowerCase().includes(filters.applied.search.toLowerCase())
  ));
  const recordForReview=selectedRecord||grnRecords[0];
  const openNew=()=>{
    setSelectedRecord(null);
    receiptRows.resetRows(goodsReceiptLines);
    setTab("Entry");
  };
  const openEdit=(index)=>{
    const record=grnRecords.find((item)=>item.id===filteredRows[index]?.[0]);
    if(!record)return;
    setSelectedRecord(record);
    receiptRows.resetRows(record.lines);
    setTab("Entry");
  };
  const openDetails=(index)=>{
    const record=grnRecords.find((item)=>item.id===filteredRows[index]?.[0]);
    if(!record)return;
    setSelectedRecord(record);
    setTab("Details");
  };
  const returnToList=()=>{
    resetDirty();
    setSelectedRecord(null);
    setTab("List");
  };
  const cancelEntry=()=>requestCancel(returnToList);
  return (
    <div className={`native-preview-page ${tab === "Entry" ? "purchase-preview-page" : "erp-transaction-list-page"} sales-invoice-modern`} onChangeCapture={() => { if (tab === "Entry") markDirty(); }} onClickCapture={(event) => { if (tab === "Entry" && event.target.closest(".billing-toolbar-button, .btn-delete")) markDirty(); }}>
      {exitDialog}
      {tab==="List"&&<PageHeader eyebrow="Track supplier receipts" title="Goods Receipt Note List" badges={[{label:"GRNs",value:filteredRows.length},{label:"Pending",value:filteredRows.filter((row)=>row[8].includes("Pending")).length},{label:"Unmatched",value:filteredRows.filter((row)=>row[10].includes("Not matched")).length}]} actions={<button type="button" className="native-btn primary" onClick={openNew}><Plus size={14}/>New Goods Receipt</button>}/>}
      {tab==="Entry"?<>
        <div className="purchase-billing-page purchase-invoice-compact native-feature-preview">
          <div className="purchase-billing-card">
            <header className="purchase-billing-header">
              <div className="purchase-billing-title-wrap"><h2>Goods Receipt Note</h2><span className="purchase-billing-badge">Preview - Backend Disabled</span></div>
              <div className="purchase-billing-header-actions"><button type="button" className="purchase-header-btn purchase-header-save-invoice" disabled title="Approval workflow is unavailable"><Save size={14}/>Submit unavailable</button><button type="button" className="erp-form-cancel-button" onClick={cancelEntry}><X size={14}/>Cancel</button><button type="button" className="purchase-header-icon-btn" title="Print unavailable" disabled><Printer size={14}/></button></div>
            </header>
            <section className="purchase-billing-section purchase-header-section">
              <div className="purchase-section-heading"><div className="purchase-section-title"><span className="purchase-section-dot"/><h3>GRN Header</h3></div><div className="purchase-header-meta"><span>GRN No: <strong>GRN-00482</strong></span></div></div>
              <div className="purchase-header-grid">
                <div className="labeled-input"><label>GRN Series</label><input className="erp-input" defaultValue="GRN"/></div>
                <div className="labeled-input"><label>GRN Number</label><input className="erp-input" defaultValue="GRN-00482"/></div>
                <div className="labeled-input"><label>Receipt Date</label><input className="erp-input" type="date" defaultValue="2026-12-18"/></div>
                <div className="labeled-input"><label>Supplier *</label><select className="erp-select" defaultValue="Apex Distributors"><option>Apex Distributors</option><option>Om Agencies</option></select></div>
                <div className="labeled-input"><label>Company *</label><select className="erp-select" defaultValue="Tata Consumer"><option>Tata Consumer</option><option>HUL</option></select></div>
                <div className="labeled-input"><label>Godown *</label><select className="erp-select" defaultValue="Main Godown"><option>Main Godown</option><option>Market Yard</option></select></div>
                <div className="labeled-input"><label>PO Reference</label><select className="erp-select" defaultValue="PO-10041"><option>PO-10041</option><option>PO-10040</option></select></div>
                <div className="labeled-input"><label>Delivery Challan</label><input className="erp-input" defaultValue="DC-88214"/></div>
                <div className="labeled-input"><label>Supplier Invoice</label><input className="erp-input" defaultValue="APX-44521"/></div>
                <div className="labeled-input" style={{gridColumn:"span 2"}}><label>Narration</label><input className="erp-input" placeholder="Narration"/></div>
              </div>
            </section>
            <section className="purchase-billing-section purchase-product-section">
              <div className="billing-section-heading billing-product-heading"><div className="billing-product-toolbar"><div className="billing-section-title"><span className="billing-section-dot"/><h3>Product Receipt</h3></div><button type="button" className="billing-toolbar-button" onClick={receiptRows.addRow}><Plus size={14}/>Add Row</button><button type="button" className="billing-toolbar-button" onClick={receiptRows.clearRows}>Clear All</button></div></div>
              <PreviewNotice>Illustrative only. Received quantities are physical receipt information; GRN does not post stock, valuation, accounting, GST or supplier outstanding.</PreviewNotice>
              <EditablePurchaseGrid columns={["Srl.","Product","Unit","Batch","MRP","Expiry","Ordered Paid","Ordered Free","Previously Received","Pending Receipt","Received Paid","Received Free","Basic Units","Remarks","PO Line"]} rows={receiptRows.rows} onCellChange={receiptRows.updateCell} onRemove={receiptRows.removeRow}/>
            </section>
            <section className="purchase-billing-section purchase-summary-section">
              <div className="purchase-summary-heading"><div className="purchase-section-title"><span className="purchase-section-dot"/><h3>Receipt Summary</h3></div><span className="entry-summary-net">Receipt Value: <strong>₹5,655.00</strong></span></div>
              <div className="summary-bar purchase-summary-grid"><div>Ordered: <span className="amount">384</span></div><div>Accepted: <span className="amount">382</span></div><div>Damaged: <span className="amount">2</span></div><div>Rejected: <span className="amount">0</span></div></div>
            </section>
            <div className="purchase-footer-actions native-feature-footer"><span className="native-entry-preview-note">Illustrative quantities and value are static; no stock or accounting is posted.</span><div><button type="button" className="erp-form-cancel-button" onClick={cancelEntry}>Cancel</button><button type="button" className="purchase-header-save-invoice" disabled title="Approval workflow is unavailable"><Save size={14}/>Submit unavailable</button></div></div>
          </div>
        </div>
      </>:tab==="List"?<>
        <PreviewNotice>Sample receipt data only. Matching and stock posting are not active.</PreviewNotice>
        <SearchFilterToolbar filters={filters} placeholder="Search GRN, PO, supplier or invoice">
          <Field label="From Date" value={filters.draft.fromDate} type="date" onChange={(value)=>filters.update("fromDate",value)}/>
          <Field label="To Date" value={filters.draft.toDate} type="date" onChange={(value)=>filters.update("toDate",value)}/>
          <Field label="Supplier" value={filters.draft.supplier} options={["All","Apex Distributors","Om Agencies"]} onChange={(value)=>filters.update("supplier",value)}/>
          <Field label="Approval" value={filters.draft.approval} options={["All","Pending"]} onChange={(value)=>filters.update("approval",value)}/>
          <Field label="Invoice Match" value={filters.draft.match} options={["All","Not matched"]} onChange={(value)=>filters.update("match",value)}/>
        </SearchFilterToolbar>
        <NativeGrid title="Goods Receipt Notes" columns={["GRN Number","Receipt Date","Supplier","PO Reference","Company / Godown","Received Qty","Accepted Qty","Damaged / Rejected","Approval","Stock Post","Invoice Match"]} rows={filteredRows} actions onView={openDetails} onEdit={openEdit} pageSize/>
      </>:tab==="Details"?<>
        <PageHeader eyebrow="Goods Receipt Notes / List" title="Goods Receipt Details" actions={<>{recordForReview.approval === "Approved" && recordForReview._id && <button type="button" className="native-btn primary" onClick={() => onConvertToPurchase?.(recordForReview._id)}>Convert to Purchase</button>}<button type="button" className="native-btn secondary" onClick={returnToList}>Back to List</button></>}/>
        <PreviewNotice>Read-only preview details. Receipt posting and approvals are not active.</PreviewNotice>
        <Summary items={[
          {label:"GRN Number",value:recordForReview.id},
          {label:"Supplier",value:recordForReview.supplier},
          {label:"PO Reference",value:recordForReview.po},
          {label:"Supplier Invoice",value:recordForReview.invoice},
          {label:"Delivery Challan",value:recordForReview.challan},
          {label:"Company / Godown",value:`${recordForReview.company} / ${recordForReview.godown}`},
          {label:"Accepted / Damaged / Rejected",value:`${recordForReview.accepted} / ${recordForReview.damaged} / ${recordForReview.rejected}`},
          {label:"Receipt Status",value:recordForReview.approval.replace(/^Demo:\s*/,"")},
        ]}/>
        <NativeGrid title="Receipt Lines" columns={["Product","Batch","Ordered Paid","Ordered Free","Previously Received","Pending Receipt","Received Paid","Received Free","Basic Units","Remarks"]} rows={recordForReview.lines.map((line)=>[line[1],line[3],line[6],line[7],line[8],line[9],line[10],line[11],line[12],line[13]])} pageSize/>
      </>:<>
        <PageHeader eyebrow="Vouchers" title="GRN Purchase Matching — Preview"/>
        <PreviewNotice>Illustrative comparison only. PO, GRN and Purchase invoice records are not linked here.</PreviewNotice>
        <Summary items={[{label:"PO Quantity",value:"384 · sample"},{label:"GRN Accepted",value:"382 · sample"},{label:"Invoiced",value:"Not linked"},{label:"Pending Basis",value:"Not defined"}]}/>
        <NativeGrid title="Three-Way Comparison — Illustrative" columns={["Product","PO Qty","GRN Accepted","Invoiced","Invoice Qty","Pending","PO Rate","Supplier Rate","Difference","Status"]} rows={[["Parle-G Gold","240","238","0","238","2","12.75","12.80","+0.05","Demo: Review"],["Lay's Classic","144","144","0","144","0","18.20","18.20","0.00","Demo: Not matched"]]} pageSize/>
      </>}
    </div>
  );
}

function ReorderPlanning({ view, distributorId, firmId }) {
  const [loading,setLoading]=useState(false);
  const [error,setError]=useState("");
  const [companies,setCompanies]=useState([]);
  const [godowns,setGodowns]=useState([]);
  const [rows,setRows]=useState([]);
  const [companyCode,setCompanyCode]=useState("");
  const [godownCode,setGodownCode]=useState("");
  const [search,setSearch]=useState("");
  const loadRequestRef=useRef(null);

  const load=async()=>{
    const scope=JSON.stringify([distributorId,firmId]);
    if(loadRequestRef.current?.scope===scope)return loadRequestRef.current.promise;
    const request={scope,promise:null};
    loadRequestRef.current=request;
    setLoading(true);setError("");
    request.promise=(async()=>{
      try {
        const params=new URLSearchParams();
        if(companyCode)params.set("companyCode",companyCode);
        if(godownCode)params.set("godownCode",godownCode);
        const [lookupResponse,reorderResponse]=await Promise.all([
          authenticatedFetch(`${API_URL}/stock/reconciliation/lookups`),
          authenticatedFetch(`${API_URL}/stock/reorder${params.size?`?${params}`:""}`)
        ]);
        const [lookups,reorder]=await Promise.all([lookupResponse.json(),reorderResponse.json()]);
        if(!lookupResponse.ok||!lookups.success)throw new Error(lookups.message||"Unable to load Company and Godown masters.");
        if(!reorderResponse.ok||!reorder.success)throw new Error(reorder.message||"Unable to load reorder planning data.");
        if(loadRequestRef.current!==request||localStorage.getItem("distributorId")!==distributorId||localStorage.getItem("firmId")!==firmId)return;
        setCompanies(lookups.companies||[]);setGodowns(lookups.godowns||[]);setRows(reorder.rows||[]);
      } catch(loadError){
        if(loadRequestRef.current===request){setRows([]);setError(loadError.message||"Unable to load reorder planning.");}
      } finally {
        if(loadRequestRef.current===request){setLoading(false);loadRequestRef.current=null;}
      }
    })();
    return request.promise;
  };
  useEffect(()=>{setCompanies([]);setGodowns([]);setRows([]);void load();},[distributorId,firmId]);

  const visibleRows=rows.filter(row=>{
    if(companyCode&&row.companyCode!==companyCode)return false;
    if(godownCode&&row.godownCode!==godownCode)return false;
    return !search||`${row.productCode} ${row.productName} ${row.godownName}`.toLowerCase().includes(search.toLowerCase());
  });
  const gridRows=visibleRows.map(row=>[
    row.productCode,
    row.productName,
    row.unit,
    row.companyName||row.companyCode,
    row.godownName||row.godownCode,
    row.currentStock,
    row.reorderLevel,
    row.minimumHolding,
    row.belowReorderLevel?"Below Reorder":"At or Above Reorder",
  ]);
  return (
    <div className="purchase-billing-page purchase-invoice-compact native-feature-preview stock-reorder-page">
      <div className="purchase-billing-card">
        <header className="purchase-billing-header">
          <div className="purchase-billing-title-wrap">
            <h2>Reorder Planning</h2>
            <span className="purchase-billing-badge">{visibleRows.length} Products</span>
          </div>
          <div className="purchase-billing-header-actions">
            <button type="button" className="native-btn secondary" onClick={load} disabled={loading}>Refresh</button>
          </div>
        </header>
        {error&&<div className="native-preview-notice" role="alert">{error} <button type="button" className="native-btn secondary" onClick={()=>void load()} disabled={loading}>Retry</button></div>}
        <section className="purchase-billing-section purchase-header-section">
          <div className="purchase-section-heading"><div className="purchase-section-title"><span className="purchase-section-dot"/><h3>Planning Filters</h3></div></div>
          <div className="purchase-header-grid grn-header-grid stock-reorder-filters">
            <label className="labeled-input"><span>Company</span><select className="erp-select" value={companyCode} onChange={event=>setCompanyCode(event.target.value)}><option value="">All Companies</option>{companies.map(row=><option key={row.companyCode} value={row.companyCode}>{row.companyName} ({row.companyCode})</option>)}</select></label>
            <label className="labeled-input"><span>Godown</span><select className="erp-select" value={godownCode} onChange={event=>setGodownCode(event.target.value)}><option value="">All Godowns</option>{godowns.map(row=><option key={row.godownCode} value={row.godownCode}>{row.godownName} ({row.godownCode})</option>)}</select></label>
            <label className="labeled-input stock-reorder-search"><span>Search</span><input className="erp-input" value={search} onChange={event=>setSearch(event.target.value)} placeholder="Product code, name or godown"/></label>
            <button type="button" className="native-btn primary stock-reorder-apply" onClick={load} disabled={loading}>Apply Filters</button>
          </div>
        </section>
        <section className="purchase-billing-section purchase-product-section stock-reorder-section">
          <div className="purchase-section-heading"><div className="purchase-section-title"><span className="purchase-section-dot"/><h3>Configured Reorder and Minimum Stock</h3></div></div>
          {loading
            ? <div className="stock-reorder-loading" role="status"><span className="erp-loading-bar erp-loading-bar--inline" aria-hidden="true"/>Loading reorder planning...</div>
            : <NativeGrid columns={["Product Code","Product Name","Unit","Company","Godown","Current Stock","Reorder Level","Minimum Holding","Status"]} rows={gridRows} pageSize/>}
        </section>
      </div>
    </div>
  );
}

function PhysicalStockReconciliation({ view, distributorId, firmId }) {
  const [currentView,setCurrentView]=useState(view==="entry"||view==="form"?"entry":"list");
  const {dirty,markDirty,resetDirty,requestCancel,dialog:exitDialog}=useFormExitGuard();
  const [tab,setTab]=useState("Stock Count");
  const [recordSearch,setRecordSearch]=useState("");
  const [loading,setLoading]=useState(false);
  const [error,setError]=useState("");
  const [successMessage,setSuccessMessage]=useState("");
  const [companies,setCompanies]=useState([]);
  const [godowns,setGodowns]=useState([]);
  const [records,setRecords]=useState([]);
  const [recordPagination,setRecordPagination]=useState({page:1,pageSize:50,total:0,loaded:0});
  const [selectedRecord,setSelectedRecord]=useState(null);
  const [companyCode,setCompanyCode]=useState("");
  const [godownCode,setGodownCode]=useState("");
  const [reconciliationDate,setReconciliationDate]=useState(new Date().toISOString().slice(0,10));
  const [countedBy,setCountedBy]=useState(localStorage.getItem("userName")||"");
  const [narration,setNarration]=useState("");
  const [lines,setLines]=useState([]);
  const [selectionExpanded,setSelectionExpanded]=useState(true);
  const [gridMaximized,setGridMaximized]=useState(false);
  const [gridPage,setGridPage]=useState(1);
  const [gridPageSize,setGridPageSize]=useState(50);
  const [gridSearch,setGridSearch]=useState("");
  const [gridStatusFilter,setGridStatusFilter]=useState("all");
  const [gridSort,setGridSort]=useState("productCode");
  const [gridSortDirection,setGridSortDirection]=useState("asc");
  const [uploadProgress,setUploadProgress]=useState(null);
  const [uploadSessionId,setUploadSessionId]=useState("");
  const lookupRequestRef=useRef(null);
  const saveInFlightRef=useRef(false);
  const snapshotRequestRef=useRef(0);
  const snapshotScopeRef=useRef(JSON.stringify([distributorId,firmId,companyCode,godownCode]));
  useEffect(()=>{
    setCurrentView(view==="entry"||view==="form"?"entry":"list");
  },[view]);
  const importInputRef=useRef(null);
  const [importPreview,setImportPreview]=useState(null);
  const isReadOnly=Boolean(selectedRecord&&!["Draft","Counted","Reviewed"].includes(selectedRecord.Status));

  const loadLookupsAndRecords=async()=>{
    const scope=JSON.stringify([distributorId,firmId]);
    if(lookupRequestRef.current?.scope===scope)return lookupRequestRef.current.promise;
    const request={scope,promise:null};
    lookupRequestRef.current=request;
    setLoading(true); setError("");
    request.promise=(async()=>{
      try {
        const [lookupResponse,listResponse]=await Promise.all([
          authenticatedFetch(`${API_URL}/stock/reconciliation/lookups`),
          authenticatedFetch(`${API_URL}/stock/reconciliation?${new URLSearchParams({page:"1",pageSize:"50",q:recordSearch})}`)
        ]);
        const [lookups,list]=await Promise.all([lookupResponse.json(),listResponse.json()]);
        if(!lookupResponse.ok||!lookups.success) throw new Error(lookups.message||"Unable to load reconciliation masters.");
        if(!listResponse.ok||!list.success) throw new Error(list.message||"Unable to load reconciliations.");
        if(lookupRequestRef.current!==request||localStorage.getItem("distributorId")!==distributorId||localStorage.getItem("firmId")!==firmId)return;
        setCompanies(lookups.companies||[]);
        setGodowns(lookups.godowns||[]);
        setRecords(list.records||[]);
        setRecordPagination(list.pagination||{page:1,pageSize:50,total:(list.records||[]).length,loaded:(list.records||[]).length});
      } catch(loadError) {
        if(lookupRequestRef.current===request)setError(loadError.message||"Unable to load reconciliation data.");
      } finally {
        if(lookupRequestRef.current===request){setLoading(false);lookupRequestRef.current=null;}
      }
    })();
    return request.promise;
  };
  useEffect(()=>{
    snapshotRequestRef.current+=1;
    snapshotScopeRef.current=JSON.stringify([distributorId,firmId,"",""]);
    setCompanies([]);setGodowns([]);setRecords([]);setSelectedRecord(null);
    setCompanyCode("");setGodownCode("");setLines([]);
    void loadLookupsAndRecords();
  },[distributorId,firmId]);
  useEffect(()=>{
    if(currentView!=="list")return undefined;
    const timeout=window.setTimeout(async()=>{
      try {
        const response=await authenticatedFetch(`${API_URL}/stock/reconciliation?${new URLSearchParams({page:String(recordPagination.page),pageSize:"50",q:recordSearch})}`);
        const body=await response.json();
        if(response.ok&&body.success){
          setRecords(body.records||[]);
          setRecordPagination(body.pagination||{page:1,pageSize:50,total:(body.records||[]).length,loaded:(body.records||[]).length});
        }
      } catch {}
    },250);
    return()=>window.clearTimeout(timeout);
  },[recordSearch,recordPagination.page,currentView,distributorId,firmId]);

  const changeStockIdentity=(nextCompanyCode,nextGodownCode)=>{
    snapshotRequestRef.current+=1;
    snapshotScopeRef.current=JSON.stringify([distributorId,firmId,nextCompanyCode,nextGodownCode]);
    setCompanyCode(nextCompanyCode);setGodownCode(nextGodownCode);
    setLines([]);setError("");setLoading(false);setSelectionExpanded(true);setGridPage(1);setGridSearch("");
  };
  const requestStockIdentityChange=(nextCompanyCode,nextGodownCode)=>{
    const change=()=>changeStockIdentity(nextCompanyCode,nextGodownCode);
    if(lines.length)requestCancel(change,{saving:loading});
    else change();
  };

  const openNew=()=>{
    resetDirty();
    setSelectedRecord(null); setLines([]); setNarration("");
    setReconciliationDate(new Date().toISOString().slice(0,10));
    setSelectionExpanded(true);setGridPage(1);setGridSearch("");
    setCurrentView("entry");
  };
  const loadSnapshot=async()=>{
    if(!companyCode||!godownCode){setError("Select Company and Godown before loading stock.");return;}
    const request=++snapshotRequestRef.current;
    const scope=JSON.stringify([distributorId,firmId,companyCode,godownCode]);
    snapshotScopeRef.current=scope;
    const isCurrentRequest=()=>request===snapshotRequestRef.current&&scope===snapshotScopeRef.current&&
      localStorage.getItem("distributorId")===distributorId&&localStorage.getItem("firmId")===firmId;
    setLoading(true); setError("");
    try {
      const response=await authenticatedFetch(`${API_URL}/stock/reconciliation/snapshot?${new URLSearchParams({companyCode,godownCode})}`);
      const body=await response.json();
      if(!response.ok||!body.success) throw new Error(body.message||"Unable to load stock snapshot.");
      if(!isCurrentRequest())return;
      setLines(body.lines||[]);
      setSelectionExpanded(false);setGridMaximized(true);setGridPage(1);
    } catch(loadError){if(isCurrentRequest()){setLines([]);setError(loadError.message||"Unable to load stock snapshot.");}}
    finally{if(isCurrentRequest())setLoading(false);}
  };
  const openRecord=async(record)=>{
    setLoading(true);setError("");
    try {
      const response=await authenticatedFetch(`${API_URL}/stock/reconciliation/${encodeURIComponent(record._id)}`);
      const body=await response.json();
      if(!response.ok||!body.success) throw new Error(body.message||"Unable to load reconciliation.");
      setSelectedRecord(body.record);
      resetDirty();
      changeStockIdentity(body.record.CompanyCode||"",body.record.GDCode||"");
      setReconciliationDate(body.record.ReconciliationDate||"");setCountedBy(body.record.CountedBy||"");
      setNarration(body.record.Narration||"");setLines(body.record.Lines||[]);setSelectionExpanded(false);setGridPage(1);setCurrentView("entry");setTab("Stock Count");
    } catch(loadError){setError(loadError.message||"Unable to load reconciliation.");}
    finally{setLoading(false);}
  };
  const approveReconciliationFromList=async(record)=>{
    setLoading(true);setError("");setSuccessMessage("");
    try{
      let recordId=record._id;
      if(["Draft","Counted","Reviewed","Adjustment Draft Generated"].includes(record.Status)){
        const generateResponse=await authenticatedFetch(`${API_URL}/stock/reconciliation/${encodeURIComponent(recordId)}/generate`,{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({reason:record.Narration||""})});
        const generated=await generateResponse.json();
        if(!generateResponse.ok||!generated.success)throw new Error(generated.message||"Unable to approve reconciliation.");
      }
      const postResponse=await authenticatedFetch(`${API_URL}/stock/reconciliation/${encodeURIComponent(recordId)}/post`,{method:"POST"});
      const posted=await postResponse.json();
      if(!postResponse.ok||!posted.success)throw new Error(posted.message||"Unable to post reconciliation.");
      setSuccessMessage("Reconciliation approved and posted.");
      await loadLookupsAndRecords();
    }catch(approveError){setError(approveError.message||"Unable to approve reconciliation.");}
    finally{setLoading(false);}
  };
  const cancelReconciliationFromList=async(record)=>{
    const confirmed=await appConfirm({
      type:"danger",
      title:record.Status==="Posted"?"Reverse reconciliation?":"Cancel reconciliation draft?",
      message:record.Status==="Posted"
        ?`Reverse reconciliation ${record.ReconciliationNo||""} and all generated stock adjustments exactly once?`
        :`Cancel reconciliation ${record.ReconciliationNo||""} and its pending drafts?`,
      confirmText:record.Status==="Posted"?"Reverse Reconciliation":"Cancel Draft",
      cancelText:"Keep",
    });
    if(!confirmed)return;
    setLoading(true);setError("");
    try{
      const response=await authenticatedFetch(`${API_URL}/stock/reconciliation/${encodeURIComponent(record._id)}/cancel`,{method:"POST"});
      const body=await response.json();
      if(!response.ok||!body.success)throw new Error(body.message||"Unable to cancel reconciliation.");
      setSuccessMessage(record.Status==="Posted"?"Reconciliation reversed.":"Reconciliation draft cancelled.");
      await loadLookupsAndRecords();
    }catch(cancelError){setError(cancelError.message||"Unable to cancel reconciliation.");}
    finally{setLoading(false);}
  };
  const updatePhysicalQuantity=(lineId,value)=>{
    markDirty();
    setLines(current=>current.map(line=>{
      if(line.lineId!==lineId)return line;
      if(String(value??"")===""){
        return {...line,physicalQuantity:"",difference:null,differenceValue:null,countStatus:"Not Counted",adjustmentType:"Not Counted",adjustmentQuantity:0,reason:""};
      }
      const physical=Number(value);
      if(!Number.isFinite(physical)||physical<0){
        return {...line,physicalQuantity:String(value),difference:null,differenceValue:null,countStatus:"Invalid",adjustmentType:"Requires Investigation",adjustmentQuantity:0};
      }
      const erp=Number(line.erpQuantity||0);
      const difference=physical-erp;
      const investigation=erp<0;
      const updatedLine={...line,physicalQuantity:physical,difference,countStatus:"Counted",
        adjustmentType:investigation?"Requires Investigation":difference>0?"Stock In":difference<0?"Stock Out":"Matched",
        adjustmentQuantity:investigation?0:Math.abs(difference),
        verificationStatus:investigation?"Negative ERP Stock":"Stock Verified",differenceValue:null};
      return {...updatedLine,differenceValue:reconciliationLineDifferenceValue(updatedLine,false)};
    }));
  };
  const persistDraft=async(lineOverride=null)=>{
    const sourceLines=lineOverride||lines;
    if(!companyCode||!godownCode||!sourceLines.length)throw new Error("Select Company, Godown and load stock before saving.");
    if(sourceLines.some(line=>line.countStatus==="Invalid"))throw new Error("Correct negative physical quantities before saving.");
    const stagedLineCount=sourceLines.length;
    if(stagedLineCount>250){
      const createResponse=await authenticatedFetch(`${API_URL}/stock/reconciliation/upload/session`,{
        method:"POST",headers:{"Content-Type":"application/json"},
        body:JSON.stringify({companyCode,godownCode,reconciliationDate,countedBy,narration,totalLines:stagedLineCount,snapshotAt:sourceLines[0]?.snapshotAt,reconciliationId:selectedRecord?._id||""})
      });
      const created=await createResponse.json();
      if(!createResponse.ok||!created.success)throw new Error(created.message||"Unable to start reconciliation upload.");
      setUploadSessionId(created.sessionId);
      try{localStorage.setItem("erp-physical-reconciliation-upload",JSON.stringify({sessionId:created.sessionId,distributorId,firmId,expiresAt:created.expiresAt}));}catch{}
      const checksum=async(value)=>{
        const digest=await crypto.subtle.digest("SHA-256",new TextEncoder().encode(JSON.stringify(value)));
        return [...new Uint8Array(digest)].map(byte=>byte.toString(16).padStart(2,"0")).join("");
      };
      const chunkSize=250;
      const chunkCount=Math.ceil(stagedLineCount/chunkSize);
      for(let chunkIndex=0;chunkIndex<chunkCount;chunkIndex+=1){
        const chunk=sourceLines.slice(chunkIndex*chunkSize,(chunkIndex+1)*chunkSize);
        const chunkChecksum=await checksum(chunk);
        let uploaded=false;
        let chunkError=null;
        for(let attempt=0;attempt<3&&!uploaded;attempt+=1){
          try {
            setUploadProgress({received:chunkIndex+(attempt===0?0:1),total:chunkCount,label:`Uploading chunk ${chunkIndex+1} of ${chunkCount}`});
            const response=await authenticatedFetch(`${API_URL}/stock/reconciliation/upload/${encodeURIComponent(created.sessionId)}/chunk/${chunkIndex}`,{
              method:"PUT",headers:{"Content-Type":"application/json"},
              body:JSON.stringify({checksum:chunkChecksum,lines:chunk})
            });
            const body=await response.json();
            if(!response.ok||!body.success)throw new Error(body.message||"Unable to upload reconciliation chunk.");
            uploaded=true;
            setUploadProgress({received:chunkIndex+1,total:chunkCount,label:`Uploaded chunk ${chunkIndex+1} of ${chunkCount}`});
          } catch(error){chunkError=error;}
        }
        if(!uploaded)throw new Error(chunkError?.message||`Unable to upload reconciliation chunk ${chunkIndex+1}.`);
      }
      setUploadProgress({received:chunkCount,total:chunkCount,label:"Finalizing reconciliation draft"});
      const finalizeResponse=await authenticatedFetch(`${API_URL}/stock/reconciliation/upload/${encodeURIComponent(created.sessionId)}/finalize`,{
        method:"POST",headers:{"Content-Type":"application/json"},body:"{}"
      });
      const finalized=await finalizeResponse.json();
      if(!finalizeResponse.ok||!finalized.success)throw new Error(finalized.message||"Unable to finalize reconciliation draft.");
      setUploadProgress(null);
      setUploadSessionId("");
      try{localStorage.removeItem("erp-physical-reconciliation-upload");}catch{}
      return finalized.record;
    }
    const reconciliationOperationId=selectedRecord?._id?"":(crypto?.randomUUID?.()||`reconciliation-${Date.now()}-${Math.random()}`);
    const response=await authenticatedFetch(selectedRecord?._id?`${API_URL}/stock/reconciliation/${encodeURIComponent(selectedRecord._id)}`:`${API_URL}/stock/reconciliation`,{
      method:selectedRecord?._id?"PUT":"POST",headers:{"Content-Type":"application/json",...(reconciliationOperationId?{"Idempotency-Key":reconciliationOperationId}:{})},
      body:JSON.stringify({companyCode,godownCode,reconciliationDate,countedBy,narration,snapshotAt:sourceLines[0]?.snapshotAt,lines:sourceLines})
    });
    const body=await response.json();
    if(!response.ok||!body.success)throw new Error(body.message||"Unable to save reconciliation.");
    return body.record;
  };
  const saveDraft=async()=>{
    if(saveInFlightRef.current)return;
    saveInFlightRef.current=true;
    setLoading(true);setError("");setSuccessMessage("");
    try {
      const record=await persistDraft();
      setSelectedRecord(record);setLines(record.Lines||lineOverride||lines);
      resetDirty();
      setSuccessMessage("Record saved successfully.");
      await loadLookupsAndRecords();
    } catch(saveError){setError(saveError.message||"Unable to save reconciliation.");}
    finally{saveInFlightRef.current=false;setLoading(false);}
  };
  const saveAndApprove=async(lineOverride=null)=>{
    if(saveInFlightRef.current)return;
    saveInFlightRef.current=true;
    setLoading(true);setError("");setSuccessMessage("");
    try {
      const record=await persistDraft(lineOverride);
      setSelectedRecord(record);setLines(record.Lines||lines);
      resetDirty();
      const generateResponse=await authenticatedFetch(`${API_URL}/stock/reconciliation/${encodeURIComponent(record._id)}/generate`,{
        method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({reason:narration})
      });
      const generated=await generateResponse.json();
      if(!generateResponse.ok||!generated.success)throw new Error(generated.message||"Unable to generate adjustment drafts.");
      setSelectedRecord({...record,Status:"Adjustment Draft Generated"});
      const postResponse=await authenticatedFetch(`${API_URL}/stock/reconciliation/${encodeURIComponent(record._id)}/post`,{method:"POST"});
      const posted=await postResponse.json();
      if(!postResponse.ok||!posted.success)throw new Error(posted.message||"Draft saved, but approval could not be completed.");
      await openRecord({_id:record._id});await loadLookupsAndRecords();
      setSuccessMessage("Record saved successfully.");
    } catch(approvalError){setError(approvalError.message||"Unable to save and approve reconciliation.");}
    finally{saveInFlightRef.current=false;setLoading(false);}
  };
  const generate=async()=>{
    if(!selectedRecord?._id){setError("Save the reconciliation before generating drafts.");return;}
    setLoading(true);setError("");
    try {
      const response=await authenticatedFetch(`${API_URL}/stock/reconciliation/${encodeURIComponent(selectedRecord._id)}/generate`,{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({reason:narration})});
      const body=await response.json();
      if(!response.ok||!body.success)throw new Error(body.message||"Unable to generate adjustment drafts.");
      await openRecord({_id:selectedRecord._id});setTab("Stock Adjustment Approval");
    } catch(generateError){setError(generateError.message||"Unable to generate adjustment drafts.");}
    finally{setLoading(false);}
  };
  const post=async()=>{
    if(!selectedRecord?._id)return;
    setLoading(true);setError("");
    try {
      const response=await authenticatedFetch(`${API_URL}/stock/reconciliation/${encodeURIComponent(selectedRecord._id)}/post`,{method:"POST"});
      const body=await response.json();
      if(!response.ok||!body.success)throw new Error(body.message||"Unable to post reconciliation.");
      await openRecord({_id:selectedRecord._id});await loadLookupsAndRecords();
    } catch(postError){setError(postError.message||"Unable to post reconciliation.");}
    finally{setLoading(false);}
  };
  const cancelReconciliation=async()=>{
    if(!selectedRecord?._id)return;
    const isPosted=selectedRecord.Status==="Posted";
    const confirmed=await appConfirm({
      type:"danger",
      title:isPosted?"Reverse posted reconciliation?":"Cancel reconciliation draft?",
      message:isPosted
        ?"Reverse this posted reconciliation and its generated stock adjustments?"
        :"Cancel this reconciliation and any pending generated adjustment drafts?",
      confirmText:isPosted?"Reverse Reconciliation":"Cancel Draft",
      cancelText:"Keep Reconciliation",
    });
    if(!confirmed)return;
    setLoading(true);setError("");
    try {
      const response=await authenticatedFetch(`${API_URL}/stock/reconciliation/${encodeURIComponent(selectedRecord._id)}/cancel`,{method:"POST"});
      const body=await response.json();
      if(!response.ok||!body.success)throw new Error(body.message||"Unable to cancel reconciliation.");
      await openRecord({_id:selectedRecord._id});await loadLookupsAndRecords();
    } catch(cancelError){setError(cancelError.message||"Unable to cancel reconciliation.");}
    finally{setLoading(false);}
  };
  const exportExcel=()=>{
    const rows=lines.map(line=>({
      "Source Reconciliation":selectedRecord?.ReconciliationNo||"",
      "Line ID":line.lineId,"Product Code":line.productCode,"Product Name":line.productName,
      "Company":selectedRecord?.CompanyName||companyCode,"Godown":selectedRecord?.GodownName||godownCode,
      "Batch":line.batch,"MRP":line.mrp,"Unit":line.unit,"BoxPack":line.boxPack,
      "Batch PRate":reconciliationLineCost(line)??"",
      "ERP Quantity":line.erpQuantity,"Physical Quantity":line.physicalQuantity===""||line.physicalQuantity==null?"":line.physicalQuantity,
      "Difference":line.difference??"","Difference Value":reconciliationLineDifferenceValue(line)??"",
      "Snapshot At":line.snapshotAt||selectedRecord?.SnapshotAt||"",
      "Adjustment":line.adjustmentType,"Reason":line.reason||""
    }));
    const sheet=XLSX.utils.json_to_sheet(rows);
    const workbook=XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(workbook,sheet,"Physical Count");
    XLSX.writeFile(workbook,`${selectedRecord?.ReconciliationNo||"Physical-Stock-Count"}.xlsx`);
  };
  const downloadTemplate=()=>{
    const template=[{
      "Product Code":"",
      "Product Name":"",
      "Company":selectedRecord?.CompanyName||companyCode,
      "Godown":selectedRecord?.GodownName||godownCode,
      "Batch":"",
      "MRP":"",
      "Unit":"",
      "Pack":"",
      "ERP Quantity for Reference":"",
      "Physical Quantity":"",
      "Reason":"",
      "Remarks":"",
    }];
    const sheet=XLSX.utils.json_to_sheet(template);
    const workbook=XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(workbook,sheet,"Physical Count Template");
    XLSX.writeFile(workbook,"Physical-Stock-Count-Template.xlsx");
  };
  const downloadAdjustmentFile=(direction)=>{
    const adjustmentLines=lines.filter(line=>line.adjustmentType===direction);
    if(!adjustmentLines.length){setError(`There are no valid ${direction} lines to export.`);return;}
    const rows=adjustmentLines.map(line=>({
      "Source Reconciliation":selectedRecord?.ReconciliationNo||"",
      "Source Line ID":line.lineId,
      "Company":selectedRecord?.CompanyName||companyCode,
      "Godown":selectedRecord?.GodownName||godownCode,
      "Product Code":line.productCode,
      "Product Identity":line.productId||line.productCode,
      "Product Name":line.productName,
      "Batch":line.batch,
      "MRP":line.mrp,
      "Unit":line.unit,
      "BoxPack":line.boxPack,
      "Batch PRate":reconciliationLineCost(line)??"",
      "Verified ERP Quantity":line.erpQuantity,
      "Physical Quantity":line.physicalQuantity,
      "Adjustment Quantity":line.adjustmentQuantity,
      "Difference Value":reconciliationLineDifferenceValue(line)??"",
      "Adjustment Direction":direction,
      "Reason":line.reason||"",
    }));
    const workbook=XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(workbook,XLSX.utils.json_to_sheet(rows),direction==="Stock In"?"Stock In":"Stock Out");
    XLSX.writeFile(workbook,`${selectedRecord?.ReconciliationNo||"Physical-Stock-Count"}-${direction==="Stock In"?"STOCK-IN":"STOCK-OUT"}.xlsx`);
  };
  const importExcel=async(event)=>{
    const file=event.target.files?.[0];
    if(!file)return;
    if(!companyCode||!godownCode){setError("Select Company and Godown before importing.");event.target.value="";return;}
    setLoading(true);setError("");setImportPreview(null);
    try {
      const data=await file.arrayBuffer();
      const workbook=XLSX.read(data,{type:"array"});
      const sheet=workbook.Sheets[workbook.SheetNames[0]];
      const rows=XLSX.utils.sheet_to_json(sheet,{defval:""});
      const snapshotsByIdentity=new Map(lines.map(line=>[
        `${String(line.productCode).toUpperCase()}\u0000${String(line.batch||".")}\u0000${Number(line.mrp||0)}`,line
      ]));
      const normalized=rows.map(row=>{
        const productCode=String(row["Product Code"]||row.productCode||"").trim();
        const batch=String(row["Batch"]||row.batch||".").trim()||".";
        const mrp=row["MRP"]??row.mrp;
        const snapshot=snapshotsByIdentity.get(`${productCode.toUpperCase()}\u0000${batch}\u0000${Number(mrp||0)}`);
        return {
          productCode,batch,mrp,
          physicalQuantity:row["Physical Quantity"]??row.physicalQuantity,
          ...(snapshot?{
            lineId:snapshot.lineId,erpQuantity:snapshot.erpQuantity,
            inventoryCost:snapshot.inventoryCost,purchaseRate:snapshot.purchaseRate,
            snapshotAt:snapshot.snapshotAt,
          }:{}),
        };
      });
      if(normalized.length>250){
        if(normalized.length>10000)throw new Error("The reconciliation import supports at most 10000 rows.");
        const createResponse=await authenticatedFetch(`${API_URL}/stock/reconciliation/upload/session`,{
          method:"POST",headers:{"Content-Type":"application/json"},
          body:JSON.stringify({companyCode,godownCode,reconciliationDate,countedBy,narration,totalLines:normalized.length,snapshotAt:normalized[0]?.snapshotAt,reconciliationId:selectedRecord?._id||"",importMode:"Excel"})
        });
        const created=await createResponse.json();
        if(!createResponse.ok||!created.success)throw new Error(created.message||"Unable to start reconciliation import.");
        for(let chunkIndex=0;chunkIndex<created.chunkCount;chunkIndex+=1){
          const chunk=normalized.slice(chunkIndex*created.chunkSize,(chunkIndex+1)*created.chunkSize);
          const digest=await crypto.subtle.digest("SHA-256",new TextEncoder().encode(JSON.stringify(chunk)));
          const checksum=[...new Uint8Array(digest)].map(byte=>byte.toString(16).padStart(2,"0")).join("");
          let uploaded=false;
          for(let attempt=0;attempt<3&&!uploaded;attempt+=1){
            const chunkResponse=await authenticatedFetch(`${API_URL}/stock/reconciliation/upload/${encodeURIComponent(created.sessionId)}/chunk/${chunkIndex}`,{
              method:"PUT",headers:{"Content-Type":"application/json"},
              body:JSON.stringify({checksum,lines:chunk})
            });
            const chunkBody=await chunkResponse.json();
            if(chunkResponse.ok&&chunkBody.success)uploaded=true;
          }
          if(!uploaded)throw new Error(`Unable to upload reconciliation import chunk ${chunkIndex+1}.`);
        }
        const finalizeResponse=await authenticatedFetch(`${API_URL}/stock/reconciliation/upload/${encodeURIComponent(created.sessionId)}/finalize`,{
          method:"POST",headers:{"Content-Type":"application/json"},body:"{}"
        });
        const finalized=await finalizeResponse.json();
        if(!finalizeResponse.ok||!finalized.success)throw new Error(finalized.message||"Unable to finalize reconciliation import.");
        const record=finalized.record;
        setSelectedRecord(record);setLines(record.Lines||[]);
        setImportPreview({
          accepted:(record.Lines||[]).filter(line=>line.countStatus==="Counted"),
          rejected:(record.Lines||[]).filter(line=>line.countStatus==="Invalid"||line.countStatus==="Not Counted"),
          duplicates:[],
          stockIn:(record.Totals?.excesses||0),stockOut:(record.Totals?.shortages||0),
          matched:record.Totals?.matched||0,uncounted:record.Totals?.uncounted||0,
        });
        const confirmed=await appConfirm({
          type:"warning",
          title:"Post imported reconciliation?",
          message:`Post ${normalized.length} imported lines and generate the required Stock In and Stock Out vouchers?`,
          confirmText:"Confirm and Post",
          cancelText:"Cancel",
        });
        if(!confirmed)return;
        const generateResponse=await authenticatedFetch(`${API_URL}/stock/reconciliation/${encodeURIComponent(record._id)}/generate`,{
          method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({reason:"Authorized Excel physical count import"})
        });
        const generated=await generateResponse.json();
        if(!generateResponse.ok||!generated.success)throw new Error(generated.message||"Unable to generate imported reconciliation adjustments.");
        const postResponse=await authenticatedFetch(`${API_URL}/stock/reconciliation/${encodeURIComponent(record._id)}/post`,{method:"POST"});
        const posted=await postResponse.json();
        if(!postResponse.ok||!posted.success)throw new Error(posted.message||"Unable to post imported reconciliation.");
        setSuccessMessage("Imported reconciliation posted successfully.");
        await openRecord({_id:record._id});
        await loadLookupsAndRecords();
        return;
      }
      const response=await authenticatedFetch(`${API_URL}/stock/reconciliation/import`,{
        method:"POST",headers:{"Content-Type":"application/json"},
        body:JSON.stringify({companyCode,godownCode,rows:normalized})
      });
      const body=await response.json();
      if(!response.ok||!body.success)throw new Error(body.message||"Unable to validate import.");
      if((body.preview.rejected||[]).length || (body.preview.duplicates||[]).length){
        throw new Error(`Import validation failed: ${body.preview.rejected.length} rejected and ${body.preview.duplicates.length} duplicate rows. No records were posted.`);
      }
      setImportPreview(body.preview);
      if(body.preview.accepted.length){
        markDirty();
        const acceptedByIdentity=new Map(body.preview.accepted.map(row=>[
          `${row.productCode.toUpperCase()}\u0000${row.batch}\u0000${row.mrp}`,row
        ]));
        const updatedLines=lines.map(line=>{
          const row=acceptedByIdentity.get(`${line.productCode.toUpperCase()}\u0000${line.batch}\u0000${line.mrp}`);
          return row?{
            ...line,
            physicalQuantity:row.physicalQuantity,
            erpQuantity:row.erpQuantity,
            inventoryCost:row.inventoryCost,
            purchaseRate:row.purchaseRate,
            snapshotAt:row.snapshotAt,
            difference:row.difference??null,
            differenceValue:row.differenceValue??null,
            countStatus:row.countStatus,
            adjustmentType:row.adjustmentType,
            adjustmentQuantity:row.adjustmentQuantity||0,
            reason:"Authorized Excel physical count import",
          }:line;
        });
        const confirmed=await appConfirm({
          type:"warning",
          title:"Post imported reconciliation?",
          message:`Post ${body.preview.accepted.length} validated imported lines and generate the required Stock In and Stock Out vouchers?`,
          confirmText:"Confirm and Post",
          cancelText:"Cancel",
        });
        if(!confirmed)return;
        await saveAndApprove(updatedLines);
      }
    } catch(importError){setError(importError.message||"Unable to import physical count.");}
    finally{setLoading(false);event.target.value="";}
  };
  const totals=lines.reduce((acc,line)=>{
    if(line.countStatus==="Counted")acc.counted++;else acc.uncounted++;
    if(line.adjustmentType==="Matched")acc.matched++;
    if(line.adjustmentType==="Stock Out")acc.shortages++;
    if(line.adjustmentType==="Stock In")acc.excesses++;
    if(line.verificationStatus==="Negative ERP Stock"||line.adjustmentType==="Requires Investigation")acc.investigation++;
    return acc;
  },{counted:0,uncounted:0,matched:0,shortages:0,excesses:0,investigation:0});
  const valueTotals=lines.reduce((acc,line)=>{
    const difference=Number(line.difference);
    if(line.countStatus!=="Counted"||!Number.isFinite(difference))return acc;
    const value=reconciliationLineDifferenceValue(line);
    if(value===null){
      if(difference!==0)acc.unvalued++;
      return acc;
    }
    if(value<0)acc.shortage+=Math.abs(value);
    if(value>0)acc.excess+=value;
    acc.net+=value;
    return acc;
  },{shortage:0,excess:0,net:0,unvalued:0});
  const returnToList=()=>{resetDirty();setCurrentView("list");};
  const cancelEntry=()=>requestCancel(returnToList,{saving:loading});
  const requestSnapshot=()=>{
    if(lines.length)requestCancel(()=>void loadSnapshot(),{saving:loading});
    else void loadSnapshot();
  };
  useEffect(()=>{
    if(!dirty)return undefined;
    const protectUnsavedChanges=(event)=>{
      event.preventDefault();
      event.returnValue="";
    };
    window.addEventListener("beforeunload",protectUnsavedChanges);
    return ()=>window.removeEventListener("beforeunload",protectUnsavedChanges);
  },[dirty]);
  const visibleRecords=records.filter(record=>[
    record.ReconciliationNo,
    record.ReconciliationDate,
    record.CompanyName||record.CompanyCode,
    record.GodownName||record.GDCode,
    record.CountedBy,
    record.Status,
  ].some(value=>String(value??"").toLowerCase().includes(recordSearch.trim().toLowerCase())));
  const filteredGridLines=useMemo(()=>{
    const query=gridSearch.trim().toLowerCase();
    const matches=lines.filter(line=>{
      const difference=Number(line.difference);
      const matchesStatus=gridStatusFilter==="all"||
        (gridStatusFilter==="counted"&&line.countStatus==="Counted")||
        (gridStatusFilter==="uncounted"&&line.countStatus!=="Counted")||
        (gridStatusFilter==="matched"&&line.adjustmentType==="Matched")||
        (gridStatusFilter==="shortage"&&line.adjustmentType==="Stock Out")||
        (gridStatusFilter==="excess"&&line.adjustmentType==="Stock In")||
        (gridStatusFilter==="investigation"&&line.adjustmentType==="Requires Investigation");
      const matchesSearch=!query||[
        line.productCode,line.productName,line.batch,line.mrp,line.unit,line.erpQuantity,
        line.physicalQuantity,line.difference,line.countStatus,line.reason,
      ].some(value=>String(value??"").toLowerCase().includes(query));
      return matchesStatus&&matchesSearch;
    });
    const numericFields=["mrp","erpQuantity","physicalQuantity","difference","inventoryCost"];
    return matches.sort((left,right)=>{
      const leftValue=gridSort==="inventoryCost"?reconciliationLineCost(left):left[gridSort];
      const rightValue=gridSort==="inventoryCost"?reconciliationLineCost(right):right[gridSort];
      let comparison;
      if(numericFields.includes(gridSort)){
        const leftNumber=leftValue===""||leftValue==null?null:Number(leftValue);
        const rightNumber=rightValue===""||rightValue==null?null:Number(rightValue);
        const leftValid=leftNumber!==null&&Number.isFinite(leftNumber);
        const rightValid=rightNumber!==null&&Number.isFinite(rightNumber);
        comparison=leftValid&&rightValid?leftNumber-rightNumber:leftValid?-1:rightValid?1:0;
      }else{
        comparison=String(leftValue??"").localeCompare(String(rightValue??""),undefined,{numeric:true,sensitivity:"base"});
      }
      if(comparison!==0)return gridSortDirection==="asc"?comparison:-comparison;
      return String(left.lineId).localeCompare(String(right.lineId));
    });
  },[lines,gridSearch,gridStatusFilter,gridSort,gridSortDirection]);
  const gridPageCount=Math.max(1,Math.ceil(filteredGridLines.length/gridPageSize));
  const currentGridPage=Math.min(gridPage,gridPageCount);
  const visibleLines=filteredGridLines.slice((currentGridPage-1)*gridPageSize,currentGridPage*gridPageSize);

  if(currentView==="list"){
    return <div className="native-preview-page erp-transaction-list-page sales-invoice-modern stock-reconciliation-list-page">
      <PageHeader eyebrow="Stock Management" title="Physical Stock Reconciliation"
        badges={[{label:"Records",value:`${recordPagination.loaded} of ${recordPagination.total}`},{label:"Posted",value:records.filter(row=>row.Status==="Posted").length}]}
        actions={<><button type="button" className="native-btn secondary" onClick={loadLookupsAndRecords} disabled={loading}><RefreshCw size={14}/>Refresh</button><button type="button" className="native-btn primary" onClick={openNew}><Plus size={14}/>New Count</button></>}/>
      {error&&<div className="native-preview-notice" role="alert">{error} <button type="button" className="native-btn secondary" onClick={()=>void loadLookupsAndRecords()} disabled={loading}>Retry master lookup</button></div>}
      <div className="stock-reconciliation-list-search" role="search"><Search size={15} aria-hidden="true"/><input type="search" aria-label="Search physical reconciliations" value={recordSearch} onChange={event=>{setRecordPagination(previous=>({...previous,page:1}));setRecordSearch(event.target.value)}} placeholder="Search number, company, godown, counted by or status"/></div>
      <NativeGrid title="Physical Stock Reconciliations"
        columns={["Reconciliation","Date","Company","Godown","Lines","Counted","Excess","Shortage","Adjustment Value","Status","Approved By"]}
        rows={visibleRecords.map(record=>{
          const lines=record.Lines||[];
          const totals=record.Totals||{};
          return [
            record.ReconciliationNo,
            record.ReconciliationDate,
            record.CompanyName||record.CompanyCode,
            record.GodownName||record.GDCode,
            lines.length,
            totals.counted||0,
            totals.excesses||0,
            totals.shortages||0,
            Number(totals.inventoryIncreaseValue||0)-Number(totals.inventoryDecreaseValue||0),
            record.Status,
            record.ApprovedBy||"",
          ];
        })}
        actions onView={index=>void openRecord(visibleRecords[index])}
        onApprove={index=>void approveReconciliationFromList(visibleRecords[index])}
        onCancel={index=>void cancelReconciliationFromList(visibleRecords[index])}
        canApproveRow={index=>["Draft","Counted","Reviewed","Adjustment Draft Generated"].includes(visibleRecords[index]?.Status)}
        canCancelRow={index=>["Draft","Counted","Reviewed","Adjustment Draft Generated","Posted"].includes(visibleRecords[index]?.Status)}
        pageSize/>
      <div className="ts-grid-footer native-grid-footer">
        <div>Loaded <strong>{recordPagination.loaded}</strong> of <strong>{recordPagination.total}</strong> records</div>
        <div className="native-pagination ts-pagination">
          <button type="button" disabled={recordPagination.page<=1} onClick={()=>{const page=Math.max(1,recordPagination.page-1);setRecordPagination(previous=>({...previous,page}))}}>Previous</button>
          <button type="button" disabled={recordPagination.loaded===0||recordPagination.page*recordPagination.pageSize>=recordPagination.total} onClick={()=>{const page=recordPagination.page+1;setRecordPagination(previous=>({...previous,page}))}}>Next</button>
        </div>
      </div>
    </div>;
  }
  return <div className={`purchase-billing-page purchase-invoice-compact native-feature-preview stock-reconciliation-entry-page${gridMaximized?" is-maximized":""}${isReadOnly?" is-readonly":""}`}>
    {exitDialog}
    <div className="purchase-billing-card">
      <header className="purchase-billing-header">
        <div className="purchase-billing-title-wrap">
          <h2>Physical Stock Reconciliation</h2>
          <span className="purchase-billing-badge">{selectedRecord?.Status||"New"}</span>
        </div>
        <div className="purchase-billing-header-actions">
          {lines.length>0&&<button type="button" className="native-btn secondary" onClick={()=>setGridMaximized(value=>!value)}>{gridMaximized?"Exit Maximized":"Maximize"}</button>}
          <button type="button" className="native-btn secondary" onClick={cancelEntry}>Back to List</button>
          {selectedRecord?.Status==="Posted"&&<button type="button" className="native-btn secondary reconciliation-reverse-action" onClick={cancelReconciliation} disabled={loading}>Reverse Reconciliation</button>}
          {selectedRecord&&["Draft","Counted","Reviewed","Adjustment Draft Generated"].includes(selectedRecord.Status)&&<button type="button" className="native-btn secondary" onClick={cancelReconciliation} disabled={loading}>Cancel Draft</button>}
          {(!selectedRecord||["Draft","Counted","Reviewed"].includes(selectedRecord.Status))&&<button type="button" className="native-btn primary" onClick={saveDraft} disabled={loading}>{loading?"Saving…":"Save Draft"}</button>}
          {(!selectedRecord||["Draft","Counted","Reviewed"].includes(selectedRecord.Status))&&<button type="button" className="native-btn primary" onClick={()=>saveAndApprove()} disabled={loading||!lines.length}>{loading?"Saving & Posting…":"Save"}</button>}
        </div>
      </header>
      {error&&<div className="native-preview-notice" role="alert">{error}</div>}
      {successMessage&&<div className="native-preview-notice" role="status">{successMessage}</div>}
      {uploadProgress&&<div className="native-preview-notice" role="status"><strong>{uploadProgress.label}</strong> ({uploadProgress.received}/{uploadProgress.total})</div>}
      <section className="purchase-billing-section purchase-header-section stock-reconciliation-header-section">
        {selectionExpanded&&<div className="purchase-section-heading"><div className="purchase-section-title"><span className="purchase-section-dot"/><h3>Reconciliation Header</h3></div></div>}
        <div className="purchase-header-grid grn-header-grid stock-reconciliation-header-grid">
          {selectionExpanded&&<label className="labeled-input"><span>Reconciliation Number</span><input className="erp-input" value={selectedRecord?.ReconciliationNo||"Assigned on save"} readOnly/></label>}
          {selectionExpanded&&<label className="labeled-input"><span>Reconciliation Date</span><input className="erp-input" type="date" value={reconciliationDate} disabled={loading||isReadOnly} onChange={event=>{markDirty();setReconciliationDate(event.target.value);}}/></label>}
          {selectionExpanded&&<label className="labeled-input"><span>Company</span><select className="erp-select" value={companyCode} disabled={Boolean(selectedRecord)||loading} onChange={event=>requestStockIdentityChange(event.target.value,godownCode)}><option value="">Select company</option>{companies.map(row=><option key={row.companyCode} value={row.companyCode}>{row.companyName} ({row.companyCode})</option>)}</select></label>}
          {selectionExpanded&&<label className="labeled-input"><span>Godown</span><select className="erp-select" value={godownCode} disabled={Boolean(selectedRecord)||loading} onChange={event=>requestStockIdentityChange(companyCode,event.target.value)}><option value="">Select godown</option>{godowns.map(row=><option key={row.godownCode} value={row.godownCode}>{row.godownName} ({row.godownCode})</option>)}</select></label>}
          {selectionExpanded&&<label className="labeled-input"><span>Counted By</span><input className="erp-input" value={countedBy} disabled={loading||isReadOnly} onChange={event=>{markDirty();setCountedBy(event.target.value);}}/></label>}
          {selectionExpanded&&<label className="labeled-input grn-narration-field"><span>Narration</span><input className="erp-input" value={narration} disabled={loading||isReadOnly} onChange={event=>{markDirty();setNarration(event.target.value);}}/></label>}
        </div>
        {!selectionExpanded&&lines.length>0&&<div className="stock-reconciliation-selection-summary" data-testid="reconciliation-selection-summary">
          <span><strong>Date:</strong> {reconciliationDate}</span>
          <span><strong>Company:</strong> {companies.find(row=>row.companyCode===companyCode)?.companyName||companyCode}</span>
          <span><strong>Godown:</strong> {godowns.find(row=>row.godownCode===godownCode)?.godownName||godownCode}</span>
          <span><strong>Counted By:</strong> {countedBy||"—"}</span>
          <label className="stock-reconciliation-narration-summary"><span>Narration</span><input aria-label="Reconciliation narration" value={narration} readOnly={isReadOnly} disabled={loading} onChange={event=>{markDirty();setNarration(event.target.value);}}/></label>
          <span className="stock-reconciliation-loaded-count">{lines.length} product lines</span>
          {selectedRecord?.ReconciliationNo&&<span><strong>Reconciliation:</strong> {selectedRecord.ReconciliationNo}</span>}
          {selectedRecord?.StockInVoucherId&&<span><strong>Stock In Ref:</strong> {selectedRecord.StockInVoucherId}</span>}
          {selectedRecord?.StockOutVoucherId&&<span><strong>Stock Out Ref:</strong> {selectedRecord.StockOutVoucherId}</span>}
          <span className="stock-reconciliation-status-summary"><strong>Status:</strong> {selectedRecord?.Status||"New"}</span>
        </div>}
      </section>
      <input ref={importInputRef} type="file" accept=".xlsx,.xls" hidden onChange={importExcel}/>
      {importPreview&&<div className="stock-import-preview" role="status">
        <strong>Import Preview</strong>
        <span>Accepted: {importPreview.accepted.length}</span>
        <span>Rejected: {importPreview.rejected.length}</span>
        <span>Duplicate: {importPreview.duplicates.length}</span>
        <span>Stock In: {importPreview.stockIn}</span>
        <span>Stock Out: {importPreview.stockOut}</span>
        <span>Matched: {importPreview.matched}</span>
        <span>Uncounted: {importPreview.uncounted}</span>
      </div>}
      <section className="stock-reconciliation-entry-section">
        {selectionExpanded&&<div className="stock-reconciliation-section-heading purchase-section-heading"><div className="purchase-section-title"><span className="purchase-section-dot"/><h3>Physical Stock Entry</h3></div></div>}
        <div className="stock-reconciliation-product-toolbar">
          <div className="stock-reconciliation-toolbar-actions">
            <button type="button" className="billing-toolbar-button" onClick={selectionExpanded?requestSnapshot:()=>setSelectionExpanded(true)} disabled={loading||Boolean(selectedRecord)}>{selectionExpanded?"Load Stock":"Change Selection"}</button>
            <button type="button" className="billing-toolbar-button" onClick={()=>importInputRef.current?.click()} disabled={loading||Boolean(selectedRecord)}>Import Excel</button>
          </div>
          {lines.length>0&&<div className="stock-reconciliation-grid-controls" role="search">
            <label className="stock-reconciliation-grid-search"><Search size={14} aria-hidden="true"/><input type="search" aria-label="Filter reconciliation products" value={gridSearch} onChange={event=>{setGridSearch(event.target.value);setGridPage(1);}} placeholder="Search products"/></label>
            <label className="stock-reconciliation-status-filter"><span>Show</span><select aria-label="Filter reconciliation status" value={gridStatusFilter} onChange={event=>{setGridStatusFilter(event.target.value);setGridPage(1);}}>
              <option value="all">All counts</option><option value="counted">Counted</option><option value="uncounted">Uncounted</option><option value="matched">Matched</option><option value="shortage">Shortage</option><option value="excess">Excess</option><option value="investigation">Investigation</option>
            </select></label>
            <label className="stock-reconciliation-grid-sort"><span>Sort</span><select aria-label="Sort reconciliation products" value={gridSort} onChange={event=>{setGridSort(event.target.value);setGridPage(1);}}>
              <option value="productCode">Product Code</option><option value="productName">Product Name</option><option value="batch">Batch</option><option value="mrp">MRP</option><option value="erpQuantity">ERP Qty</option><option value="physicalQuantity">Physical Qty</option><option value="difference">Difference</option><option value="inventoryCost">Batch PRate</option><option value="countStatus">Count Status</option><option value="reason">Reason</option>
            </select></label>
            <button type="button" className="stock-reconciliation-grid-sort-direction" aria-label="Toggle sort direction" title={`Switch to ${gridSortDirection==="asc"?"descending":"ascending"}`} onClick={()=>setGridSortDirection(direction=>direction==="asc"?"desc":"asc")}>{gridSortDirection==="asc"?"Ascending":"Descending"}</button>
          </div>}
          <div className="stock-reconciliation-toolbar-file-actions">
            <button type="button" className="billing-toolbar-button" onClick={exportExcel} disabled={!lines.length}>Export Excel</button>
            <button type="button" className="billing-toolbar-button" onClick={downloadTemplate}>Download Template</button>
          </div>
        </div>
        <div className="stock-reconciliation-grid-scroll">
          <table className="stock-reconciliation-grid">
            <colgroup>
              <col className="reconciliation-col-number"/><col className="reconciliation-col-code"/><col className="reconciliation-col-name"/>
              <col className="reconciliation-col-batch"/><col className="reconciliation-col-mrp"/><col className="reconciliation-col-unit"/>
              <col className="reconciliation-col-box"/><col className="reconciliation-col-erp"/><col className="reconciliation-col-physical"/>
              <col className="reconciliation-col-difference"/><col className="reconciliation-col-cost"/><col className="reconciliation-col-value"/>
              <col className="reconciliation-col-status"/><col className="reconciliation-col-reason"/>
            </colgroup>
            <thead><tr><th className="sr-col">Sr</th><th className="reconciliation-product-code">Product Code</th><th className="product-name">Product Name</th><th>Batch</th><th className="numeric-col">MRP</th><th>Unit</th><th className="numeric-col">Box Pack</th><th className="numeric-col">ERP Quantity</th><th className="numeric-col">Physical Quantity</th><th className="numeric-col">Difference Qty</th><th className="numeric-col">Batch PRate</th><th className="numeric-col">Difference Value</th><th>Count Status</th><th>Reason</th></tr></thead>
            <tbody>{loading?<tr><td colSpan="14" className="stock-reconciliation-empty">Loading authoritative stock…</td></tr>:lines.length===0?<tr><td colSpan="14" className="stock-reconciliation-empty">Select Company and Godown, then click Load Stock.</td></tr>:visibleLines.length===0?<tr><td colSpan="14" className="stock-reconciliation-empty">No products match the current filter.</td></tr>:visibleLines.map((line,index)=>{
              const difference=line.difference===null||line.difference===undefined||line.difference===""?null:Number(line.difference);
              const differenceValue=reconciliationLineDifferenceValue(line);
              const rawCost=line.inventoryCost??line.purchaseRate;
              const cost=rawCost===null||rawCost===undefined||rawCost===""?null:Number(rawCost);
              const status=line.countStatus==="Invalid"?"Invalid quantity":line.adjustmentType==="Requires Investigation"?"Requires Investigation":line.countStatus||"Not Counted";
              const differenceClass=difference>0?"excess":difference<0?"shortage":"";
              return <tr key={line.lineId}>
                <td className="sr-col">{(currentGridPage-1)*gridPageSize+index+1}</td>
                <td className="reconciliation-product-code" title={line.productCode}>{line.productCode}</td>
                <td className="product-name" title={line.productName}>{line.productName}</td>
                <td title={line.batch}>{line.batch}</td>
                <td className="numeric-col">{formatStockValue(line.mrp)}</td>
                <td title={line.unit}>{line.unit}</td>
                <td className="numeric-col">{formatStockQuantity(line.boxPack||1)}</td>
                <td className="numeric-col">{formatStockQuantity(line.erpQuantity)}</td>
                <td className="numeric-col">
                  {isReadOnly
                    ? <span className="reconciliation-readonly-value" aria-label={`Physical quantity ${line.productCode}`}>{line.physicalQuantity===null||line.physicalQuantity===undefined||line.physicalQuantity===""?"—":formatStockQuantity(line.physicalQuantity)}</span>
                    : <input className="reconciliation-physical-input" aria-label={`Physical quantity ${line.productCode}`} type="number" min="0" step="any" value={line.physicalQuantity??""} disabled={loading} onChange={event=>updatePhysicalQuantity(line.lineId,event.target.value)} onKeyDown={event=>{
                      if(event.key==="Enter"){
                        event.preventDefault();
                        const inputs=[...document.querySelectorAll('.reconciliation-physical-input')];
                        const current=inputs.indexOf(event.currentTarget);
                        inputs[current+1]?.focus();
                      }
                    }} placeholder="Not counted"/>}
                </td>
                <td className={`numeric-col ${differenceClass}`}>{difference===null?"—":difference>0?`+${formatStockQuantity(difference)}`:formatStockQuantity(difference)}</td>
                <td className="numeric-col">{cost===null||!Number.isFinite(cost)?"—":formatStockValue(cost)}</td>
                <td className={`numeric-col ${differenceClass}`} title={differenceValue===null?"Not valued: a usable batch PRate is unavailable or the line requires investigation":undefined}>
                  {differenceValue===null?(line.countStatus==="Counted"&&difference!==0?"Not valued":"—"):formatSignedStockValue(differenceValue)}
                </td>
                <td><span className={`reconciliation-count-status ${line.adjustmentType==="Requires Investigation"?"is-investigation":line.countStatus==="Counted"?"is-counted":"is-uncounted"}`}>{status}</span></td>
                <td>{isReadOnly
                  ? <span className="reconciliation-readonly-reason" title={line.reason||""}>{line.reason||"—"}</span>
                  : <input className="reconciliation-reason-input" aria-label={`Reason ${line.productCode}`} value={line.reason||""} disabled={loading} onChange={event=>{markDirty();setLines(current=>current.map(row=>row.lineId===line.lineId?{...row,reason:event.target.value}:row));}}/>}
                </td>
              </tr>;
            })}</tbody>
          </table>
        </div>
        <div className="stock-reconciliation-grid-pagination">
          <label>Products per page <select aria-label="Products per page" value={gridPageSize} onChange={event=>{setGridPageSize(Number(event.target.value));setGridPage(1);}}>{[50,100,200].map(size=><option key={size} value={size}>{size}</option>)}</select></label>
          <span>Showing {filteredGridLines.length?((currentGridPage-1)*gridPageSize+1):0}–{Math.min(currentGridPage*gridPageSize,filteredGridLines.length)} of {filteredGridLines.length} products</span>
          <div><button type="button" className="native-btn secondary" onClick={()=>setGridPage(page=>Math.max(1,page-1))} disabled={currentGridPage<=1}>Previous</button><span>Page {currentGridPage} of {gridPageCount}</span><button type="button" className="native-btn secondary" onClick={()=>setGridPage(page=>Math.min(gridPageCount,page+1))} disabled={currentGridPage>=gridPageCount}>Next</button></div>
        </div>
      </section>
      {lines.length>0&&<section className="purchase-billing-section stock-reconciliation-summary-section">
        <div className="purchase-section-heading"><div className="purchase-section-title"><span className="purchase-section-dot"/><h3>Reconciliation Summary</h3></div></div>
        <Summary items={[
          {label:"Product Lines",value:lines.length},
          {label:"Counted Lines",value:totals.counted},
          {label:"Uncounted Lines",value:totals.uncounted},
          {label:"Matched Lines",value:totals.matched},
          {label:"Shortage Lines",value:totals.shortages},
          {label:"Shortage Value",value:formatStockValue(valueTotals.shortage)},
          {label:"Excess Lines",value:totals.excesses},
          {label:"Excess Value",value:formatStockValue(valueTotals.excess)},
          {label:"Net Difference Value",value:formatSignedStockValue(valueTotals.net)},
          {label:"Unvalued Differences",value:valueTotals.unvalued},
          {label:"Investigation Required",value:totals.investigation},
        ]}/>
      </section>}
    </div>
  </div>;
}

function ProfitabilityReports({ feature }) {
  const [tab,setTab]=useState(feature==="Customer Profitability"?"Customer":"Product");
  const filters=usePreviewFilters(previewFilterDefaults.profitability,["fromDate","toDate"]);
  const productReports=[
    {row:["P001","Parle-G Gold","4,820","120","₹8.42L","₹32,400","₹18,200","₹7.91L","₹5.18L","₹2.73L","34.5%","Demo: Available"],date:"2026-12-18",company:"Tata Consumer",godown:"Main Godown",category:"Biscuits"},
    {row:["P002","Lay's Classic","2,640","72","₹5.96L","₹28,900","₹12,600","₹5.55L","₹3.72L","₹1.83L","33.0%","Demo: Available"],date:"2026-08-31",company:"Nestle",godown:"Market Yard",category:"Snacks"},
    {row:["P004","Himalaya Soap","420","0","₹2.31L","₹6,200","₹0","₹2.25L","—","—","—","Demo: Unavailable"],date:"2026-04-15",company:"HUL",godown:"Main Godown",category:"Personal Care"},
  ];
  const customerReports=[
    {row:["C0012","Shree Kirana","Pune","Rahul Patil","86","₹4.82L","₹18,400","₹9,100","₹4.54L","₹2.98L","₹1.56L","34.4%","Demo: Available"],date:"2026-12-18",company:"Tata Consumer"},
    {row:["C0084","Om Foods","Nagpur","Neha Singh","64","₹3.96L","₹14,200","₹7,800","₹3.74L","₹2.41L","₹1.33L","35.6%","Demo: Available"],date:"2026-08-31",company:"Nestle"},
    {row:["C0131","Aarti Stores","Pune","Rahul Patil","42","₹2.21L","₹8,400","₹3,200","₹2.09L","—","—","—","Demo: Unavailable"],date:"2026-04-15",company:"HUL"},
  ];
  const changeTab=(nextTab)=>{
    filters.clear();
    setTab(nextTab);
  };
  const visibleProductReports=productReports.filter((record)=>(
    isWithinPreviewDateRange(record.date,filters.applied.fromDate,filters.applied.toDate)
    && (filters.applied.company==="All"||record.company===filters.applied.company)
    && (filters.applied.godown==="All"||record.godown===filters.applied.godown)
    && (filters.applied.category==="All"||record.category===filters.applied.category)
    && `${record.row[0]} ${record.row[1]}`.toLowerCase().includes(filters.applied.product.toLowerCase())
    && record.row.join(" ").toLowerCase().includes(filters.applied.search.toLowerCase())
  ));
  const visibleCustomerReports=customerReports.filter((record)=>(
    isWithinPreviewDateRange(record.date,filters.applied.fromDate,filters.applied.toDate)
    && (filters.applied.company==="All"||record.company===filters.applied.company)
    && (filters.applied.area==="All"||record.row[2]===filters.applied.area)
    && (filters.applied.salesman==="All"||record.row[3]===filters.applied.salesman)
    && `${record.row[0]} ${record.row[1]}`.toLowerCase().includes(filters.applied.customer.toLowerCase())
    && record.row.join(" ").toLowerCase().includes(filters.applied.search.toLowerCase())
  ));
  const reportTitle=tab==="Product"?"Product Profitability":"Customer Profitability";
  return (
    <div className="native-preview-page erp-transaction-list-page sales-invoice-modern">
      <PageHeader eyebrow="Reports / Sales Analysis" title={reportTitle} actions={<><button type="button" className="native-btn secondary" disabled title="Report output is unavailable for sample values"><Printer size={14}/>Print unavailable</button><button type="button" className="native-btn primary" disabled title="Report export is unavailable for sample values">Export unavailable</button></>}/>
      <PreviewNotice>Illustrative values only — no ERP report query or approved cost basis is connected. Do not use these amounts as financial results.</PreviewNotice>
      <Tabs tabs={["Product","Customer"]} current={tab} onChange={changeTab}/>
      {tab==="Product"?<>
        <SearchFilterToolbar filters={filters} placeholder="Search product code or product name">
          <Field label="From Date" value={filters.draft.fromDate} type="date" onChange={(value)=>filters.update("fromDate",value)}/>
          <Field label="To Date" value={filters.draft.toDate} type="date" onChange={(value)=>filters.update("toDate",value)}/>
          <Field label="Company" value={filters.draft.company} options={["All","Tata Consumer","Nestle","HUL"]} onChange={(value)=>filters.update("company",value)}/>
          <Field label="Godown" value={filters.draft.godown} options={["All","Main Godown","Market Yard"]} onChange={(value)=>filters.update("godown",value)}/>
          <Field label="Product" value={filters.draft.product} onChange={(value)=>filters.update("product",value)}/>
          <Field label="Category" value={filters.draft.category} options={["All","Biscuits","Snacks","Personal Care"]} onChange={(value)=>filters.update("category",value)}/>
        </SearchFilterToolbar>
        <NativeGrid title="Product Profitability — Illustrative" columns={["Product","Product Name","Sales Qty","Free Qty","Gross Sales","Discount","Returns","Net Sales","Illustrative Cost","Illustrative Gross Profit","Illustrative Margin","Cost Availability"]} rows={visibleProductReports.map((record)=>record.row)} pageSize/>
      </>:<>
        <SearchFilterToolbar filters={filters} placeholder="Search customer code or customer name">
          <Field label="From Date" value={filters.draft.fromDate} type="date" onChange={(value)=>filters.update("fromDate",value)}/>
          <Field label="To Date" value={filters.draft.toDate} type="date" onChange={(value)=>filters.update("toDate",value)}/>
          <Field label="Company" value={filters.draft.company} options={["All","Tata Consumer","Nestle","HUL"]} onChange={(value)=>filters.update("company",value)}/>
          <Field label="Customer" value={filters.draft.customer} onChange={(value)=>filters.update("customer",value)}/>
          <Field label="Area" value={filters.draft.area} options={["All","Pune","Nagpur"]} onChange={(value)=>filters.update("area",value)}/>
          <Field label="Salesman" value={filters.draft.salesman} options={["All","Rahul Patil","Neha Singh"]} onChange={(value)=>filters.update("salesman",value)}/>
        </SearchFilterToolbar>
        <NativeGrid title="Customer Profitability — Illustrative" columns={["Customer","Name","Area","Salesman","Invoices","Gross Sales","Discount","Returns","Net Sales","Illustrative Cost","Illustrative Gross Profit","Illustrative Margin","Cost Availability"]} rows={visibleCustomerReports.map((record)=>record.row)} pageSize/>
      </>}
    </div>
  );
}

const isGrnFeatureDisabledResponse = (response, body) => response.status === 404 &&
  (body?.code === "GRN_FEATURE_DISABLED" || body?.message === "GRN is disabled.");

function GoodsReceiptNote({ view, onConvertToPurchase, onPreviewChangeClean }) {
  const [tab, setTab] = useState(view === "list" ? "List" : "Entry");
  const [records, setRecords] = useState([]);
  const [purchaseOrders, setPurchaseOrders] = useState([]);
  const [masterLookups, setMasterLookups] = useState({ suppliers: [], companies: [], godowns: [] });
  const [masterFilters, setMasterFilters] = useState({ supplierCode: "", companyCode: "", godownCode: "" });
  const [poPickerFilters, setPoPickerFilters] = useState({ supplierCode: "", companyCode: "", godownCode: "" });
  const [poSearch, setPoSearch] = useState("");
  const [poPickerSearch, setPoPickerSearch] = useState("");
  const [poPickerOpen, setPoPickerOpen] = useState(false);
  const [selectedPo, setSelectedPo] = useState("");
  const [poRecord, setPoRecord] = useState(null);
  const [receiptLines, setReceiptLines] = useState([]);
  const [allocationLines, setAllocationLines] = useState([]);
  const [selectedGrn, setSelectedGrn] = useState(null);
  const [receiptDate, setReceiptDate] = useState(new Date().toISOString().slice(0, 10));
  const [challanNumber, setChallanNumber] = useState("");
  const [supplierInvoiceNumber, setSupplierInvoiceNumber] = useState("");
  const [narration, setNarration] = useState("");
  const [loading, setLoading] = useState(false);
  const [poLoading, setPoLoading] = useState(true);
  const [masterLoading, setMasterLoading] = useState(true);
  const [masterLookupError, setMasterLookupError] = useState("");
  const [disabled, setDisabled] = useState(false);
  const [error, setError] = useState("");
  const [selectingPoId, setSelectingPoId] = useState("");
  const [convertingGrnId, setConvertingGrnId] = useState("");
  const { markDirty, resetDirty, requestCancel, dialog: exitDialog } = useFormExitGuard();
  const eligibleLookupSequence = useRef(0);
  const selectedPoSequence = useRef(0);
  const poSelectionInFlight = useRef(false);
  const grnConversionSequence = useRef(0);
  const grnConversionInFlight = useRef(false);
  const filters = usePreviewFilters(previewFilterDefaults.goodsReceipt, ["fromDate", "toDate"]);
  const poReference = (po) => `${po?.poSeries || "PO"}/${po?.poNumber || ""}`;
  const purchaseOrderPendingSummary = po => {
    const units = new Map();
    for (const line of po?.lines || []) {
      const factor = Math.max(Number(line.unitFactor) || 1, 0.000001);
      const unit = String(line.unit || line.basicUnit || "PCS").toUpperCase();
      const totals = units.get(unit) || { paid: 0, free: 0 };
      totals.paid += Math.max(0, Number(line.orderedBasicQuantity ?? line.orderedQuantity ?? 0) - Number(line.receivedPaidBasicQuantity || 0)) / factor;
      totals.free += Math.max(0, Number(line.freeBasicQuantity ?? line.freeQuantity ?? 0) - Number(line.receivedFreeBasicQuantity || 0)) / factor;
      units.set(unit, totals);
    }
    return [...units].map(([unit, values]) =>
      `${Number(values.paid.toFixed(3))} paid / ${Number(values.free.toFixed(3))} free ${unit}`
    ).join(" · ") || "No pending quantity";
  };
  const matchingPurchaseOrders = purchaseOrders.filter((po) => {
    const search = poPickerSearch.trim().toLowerCase();
    return !search || [
      poReference(po), po.poDate, po.supplierName, po.supplierCode,
      po.companyName, po.companyCode, po.godownName, po.godownCode,
    ].some((value) => String(value || "").toLowerCase().includes(search));
  });
  const quantitySummary = receiptLines.reduce((totals, line) => {
    const unit = String(line.basicUnit || "PCS").toUpperCase();
    const values = totals.get(unit) || { orderedPaid: 0, orderedFree: 0, receivedPaid: 0, receivedFree: 0, pendingPaid: 0, pendingFree: 0, currentPaid: 0, currentFree: 0 };
    values.orderedPaid += Number(line.orderedPaid || 0);
    values.orderedFree += Number(line.orderedFree || 0);
    values.receivedPaid += Number(line.receivedPaid || 0);
    values.receivedFree += Number(line.receivedFree || 0);
    values.pendingPaid += Number(line.pendingPaid || 0);
    values.pendingFree += Number(line.pendingFree || 0);
    values.currentPaid += Number(line.paidBasicQuantity || 0);
    values.currentFree += Number(line.freeBasicQuantity || 0);
    totals.set(unit, values);
    return totals;
  }, new Map());
  const invoiceSummary = allocationLines.reduce((totals, line) => {
    const unit = String(line.basicUnit || "PCS").toUpperCase();
    const values = totals.get(unit) || { receivedPaid: 0, receivedFree: 0, invoicedPaid: 0, invoicedFree: 0, pendingPaid: 0, pendingFree: 0 };
    const receivedPaid = Number(line.paidBasicQuantity || 0);
    const receivedFree = Number(line.freeBasicQuantity || 0);
    const invoicedPaid = Number(line.invoicedPaidBasicQuantity || 0);
    const invoicedFree = Number(line.invoicedFreeBasicQuantity || 0);
    values.receivedPaid += receivedPaid;
    values.receivedFree += receivedFree;
    values.invoicedPaid += invoicedPaid;
    values.invoicedFree += invoicedFree;
    values.pendingPaid += Math.max(0, receivedPaid - invoicedPaid);
    values.pendingFree += Math.max(0, receivedFree - invoicedFree);
    totals.set(unit, values);
    return totals;
  }, new Map());
  const formatByUnit = (key) => [...quantitySummary]
    .map(([unit, values]) => `${Number((Number(values[key]) || 0).toFixed(3))} ${unit}`)
    .join(" · ") || "0";
  const formatInvoiceByUnit = (key) => [...invoiceSummary]
    .map(([unit, values]) => `${Number((Number(values[key]) || 0).toFixed(3))} ${unit}`)
    .join(" · ") || "0";
  const loadRecords = async () => {
    setLoading(true); setError("");
    try {
      const response = await authenticatedFetch(`${API_URL}/grns`);
      const body = await response.json().catch(() => ({}));
      if (isGrnFeatureDisabledResponse(response, body)) { setDisabled(true); setRecords([]); return; }
      if (!response.ok || !body.success) throw new Error(body.message || "Unable to load GRNs.");
      setDisabled(false); setRecords(body.records || []);
    } catch (loadError) { setError(loadError.message || "Unable to load GRNs."); }
    finally { setLoading(false); }
  };
  const fetchEligiblePurchaseOrders = async (queryValues = {}) => {
    const query = new URLSearchParams();
    Object.entries(queryValues).forEach(([key, value]) => {
      const cleanValue = String(value || "").trim();
      if (cleanValue) query.set(key, cleanValue);
    });
    const queryString = query.toString();
    const response = await authenticatedFetch(
      `${API_URL}/grns/eligible-purchase-orders${queryString ? `?${queryString}` : ""}`
    );
    const body = await response.json().catch(() => ({}));
    if (isGrnFeatureDisabledResponse(response, body)) {
      setDisabled(true);
      throw new Error(body.message || "GRN is disabled.");
    }
    if (!response.ok || !body.success) throw new Error(body.message || "Unable to load eligible Purchase Orders.");
    return body.records || [];
  };
  const loadPurchaseOrders = async (queryValues = {}) => {
    const sequence = ++eligibleLookupSequence.current;
    setPoLoading(true);
    setPurchaseOrders([]);
    try {
      const recordsForFilter = await fetchEligiblePurchaseOrders(queryValues);
      if (sequence !== eligibleLookupSequence.current) return;
      setPurchaseOrders(recordsForFilter);
      setError("");
    } catch (loadError) {
      if (sequence === eligibleLookupSequence.current) {
        setPurchaseOrders([]);
        setError(loadError.message || "Unable to load eligible Purchase Orders.");
      }
    } finally {
      if (sequence === eligibleLookupSequence.current) setPoLoading(false);
    }
  };
  const loadMasterLookups = async () => {
    setMasterLoading(true);
    try {
      const response = await authenticatedFetch(`${API_URL}/purchase-orders/lookups`);
      const body = await response.json().catch(() => ({}));
      if (!response.ok || !body.success) throw new Error(body.message || "Unable to load GRN master records.");
      setMasterLookups({
        suppliers: body.suppliers || [],
        companies: body.companies || [],
        godowns: body.godowns || [],
      });
      setMasterLookupError("");
    } catch (lookupError) {
      setMasterLookupError(lookupError.message || "Unable to load GRN master records.");
    } finally {
      setMasterLoading(false);
    }
  };
  useEffect(() => {
    void loadRecords();
    void loadPurchaseOrders();
    void loadMasterLookups();
  }, []);
  useEffect(() => () => {
    grnConversionSequence.current += 1;
  }, []);

  const selectPo = async (poId, { existingRecord = false, lookupFilters = masterFilters, fromPicker = false } = {}) => {
    if (poSelectionInFlight.current) return null;
    if (!poId) {
      selectedPoSequence.current += 1;
      setSelectedPo("");
      setPoRecord(null);
      setPoSearch("");
      setReceiptLines([]);
      setAllocationLines([]);
      return null;
    }
    poSelectionInFlight.current = true;
    const sequence = ++selectedPoSequence.current;
    setSelectingPoId(poId);
    setLoading(true); setError("");
    try {
      const response = existingRecord
        ? await authenticatedFetch(`${API_URL}/purchase-orders/${encodeURIComponent(poId)}`)
        : await authenticatedFetch(`${API_URL}/grns/eligible-purchase-orders?${new URLSearchParams({
          poId,
          ...lookupFilters,
        })}`);
      const body = await response.json().catch(() => ({}));
      if (!response.ok || !body.success) throw new Error(body.message || "Unable to load Purchase Order.");
      const po = existingRecord ? body.record : body.records?.[0];
      if (!po) throw new Error("The selected Purchase Order is no longer eligible for GRN.");
      if (sequence !== selectedPoSequence.current) return null;
      const lines = (po.lines || []).map((line, index) => {
        const orderedPaid = Number(line.orderedBasicQuantity ?? line.orderedQuantity ?? 0);
        const orderedFree = Number(line.freeBasicQuantity ?? line.freeQuantity ?? 0);
        const receivedPaid = Number(line.receivedPaidBasicQuantity ?? 0);
        const receivedFree = Number(line.receivedFreeBasicQuantity ?? 0);
        return {
          poLineId: line.poLineId, sr: index + 1, productCode: line.productCode, productName: line.productName,
          basicUnit: line.basicUnit || line.unit || "PCS", unit: line.unit || line.basicUnit || "PCS",
          unitFactor: Number(line.unitFactor || 1), boxPack: Number(line.boxPack || line.pack || 1), inboxPack: Number(line.inboxPack || 1),
          batchNo: line.batchNo || "", mrp: Number(line.mrp || 0),
          expiryDate: String(line.expiryDate || line.expDate || "").slice(0, 10),
          remarks: line.remarks || "",
          orderedPaid, orderedFree, receivedPaid, receivedFree,
          pendingPaid: Math.max(0, orderedPaid - receivedPaid), pendingFree: Math.max(0, orderedFree - receivedFree),
          paidBasicQuantity: 0, freeBasicQuantity: 0,
        };
      });
      setSelectedPo(poId);
      setPoSearch(poReference(po));
      setPoRecord(po);
      setMasterFilters({
        supplierCode: po.supplierCode || "",
        companyCode: po.companyCode || "",
        godownCode: po.godownCode || "",
      });
      setReceiptLines(lines);
      if (!existingRecord) markDirty();
      if (fromPicker) {
        setPoPickerOpen(false);
        setPoPickerSearch("");
      }
      return { po, lines };
    } catch (loadError) {
      if (sequence === selectedPoSequence.current) {
        setError(loadError.message || "Unable to load Purchase Order.");
      }
      return null;
    } finally {
      poSelectionInFlight.current = false;
      setSelectingPoId("");
      if (sequence === selectedPoSequence.current) setLoading(false);
    }
  };
  const searchPurchaseOrder = async () => {
    const search = poSearch.trim();
    if (!search) { setError("Enter a Purchase Order number."); return; }
    setPoLoading(true);
    setError("");
    try {
      const matches = await fetchEligiblePurchaseOrders({
        ...masterFilters,
        poReference: search,
      });
      if (matches.length > 1) {
        setPurchaseOrders(matches);
        setPoPickerFilters(masterFilters);
        setPoPickerSearch(search);
        setPoPickerOpen(true);
        return;
      }
      const match = matches[0];
      if (!match) throw new Error("No eligible Purchase Order matches that reference.");
      setPoPickerOpen(false);
      setPoPickerSearch("");
      await selectPo(String(match._id));
    } catch (lookupError) {
      setError(lookupError.message || "Unable to resolve the Purchase Order reference.");
    } finally {
      setPoLoading(false);
    }
  };
  const updateMasterFilter = (field, value) => {
    if (selectedPo || selectedGrn) return;
    const nextFilters = { ...masterFilters, [field]: value };
    setMasterFilters(nextFilters);
    markDirty();
    void loadPurchaseOrders(nextFilters);
  };
  const updatePickerFilter = (field, value) => {
    const nextFilters = { ...poPickerFilters, [field]: value };
    setPoPickerFilters(nextFilters);
    setError("");
    void loadPurchaseOrders({ ...nextFilters, search: poPickerSearch });
  };
  const updatePickerSearch = value => {
    setPoPickerSearch(value);
    setError("");
    void loadPurchaseOrders({ ...poPickerFilters, search: value });
  };
  const openPoPicker = () => {
    setPoPickerFilters(masterFilters);
    setError("");
    const open = () => {
      if (selectedPo) markDirty();
      setPoPickerSearch("");
      setPoPickerOpen(true);
      void loadPurchaseOrders(masterFilters);
    };
    if (selectedPo) {
      requestCancel(open, { saving: loading });
      return;
    }
    open();
  };
  const closePoPicker = () => {
    if (poSelectionInFlight.current) return;
    setPoPickerOpen(false);
    setError("");
  };
  const openNew = () => {
    resetDirty();
    selectedPoSequence.current += 1;
    setSelectedGrn(null); setSelectedPo(""); setPoRecord(null); setReceiptLines([]); setAllocationLines([]);
    setMasterFilters({ supplierCode: "", companyCode: "", godownCode: "" });
    setPoPickerFilters({ supplierCode: "", companyCode: "", godownCode: "" });
    setPoSearch(""); setPoPickerSearch(""); setPoPickerOpen(false);
    setReceiptDate(new Date().toISOString().slice(0,10)); setChallanNumber(""); setSupplierInvoiceNumber(""); setNarration(""); setError(""); setTab("Entry");
    onPreviewChangeClean?.();
    void loadPurchaseOrders();
  };
  const openRecord = async (record, edit = false) => {
    setLoading(true); setError("");
    try {
      const response = await authenticatedFetch(`${API_URL}/grns/${encodeURIComponent(record._id)}`);
      const body = await response.json().catch(() => ({}));
      if (!response.ok || !body.success) throw new Error(body.message || "Unable to load GRN.");
      const allocations = body.allocations || [];
      const invoicedPaid = allocations.reduce((sum, allocation) => sum + Number(allocation.invoicedPaidBasicQuantity || 0), 0);
      const invoicedFree = allocations.reduce((sum, allocation) => sum + Number(allocation.invoicedFreeBasicQuantity || 0), 0);
      setSelectedGrn({ ...body.record, invoicedPaidBasicQuantity: invoicedPaid, invoicedFreeBasicQuantity: invoicedFree });
      setReceiptDate(body.record.receiptDate || "");
      setChallanNumber(body.record.challanNumber || ""); setSupplierInvoiceNumber(body.record.supplierInvoiceNumber || ""); setNarration(body.record.narration || "");
      const poResult = await selectPo(String(body.record.poId), { existingRecord: true });
      const allocationMap = new Map(allocations.map((allocation) => [String(allocation.poLineId), allocation]));
      if (!poResult) throw new Error("Unable to load the GRN Purchase Order.");
      const lines = poResult.lines.filter((line) => allocationMap.has(String(line.poLineId))).map((line) => {
        const allocation = allocationMap.get(String(line.poLineId));
        return {
          ...line,
          paidBasicQuantity: Number(allocation.paidBasicQuantity || 0),
          freeBasicQuantity: Number(allocation.freeBasicQuantity || 0),
          invoicedPaidBasicQuantity: Number(allocation.invoicedPaidBasicQuantity || 0),
          invoicedFreeBasicQuantity: Number(allocation.invoicedFreeBasicQuantity || 0),
        };
      });
      setReceiptLines(lines); setAllocationLines(lines);
      setTab(edit ? "Entry" : "Details");
      resetDirty();
      onPreviewChangeClean?.();
    } catch (loadError) { setError(loadError.message || "Unable to load GRN."); }
    finally { setLoading(false); }
  };
  const save = async (approveAfterSave = false) => {
    if (loading) return;
    if (!selectedPo) { setError("Select an eligible Purchase Order."); return; }
    const lines = receiptLines.filter((line) => Number(line.paidBasicQuantity) > 0 || Number(line.freeBasicQuantity) > 0)
      .map((line) => ({ poLineId: line.poLineId, paidBasicQuantity: Number(line.paidBasicQuantity), freeBasicQuantity: Number(line.freeBasicQuantity) }));
    if (!lines.length) { setError("Enter at least one receipt quantity."); return; }
    setLoading(true); setError("");
    try {
      const isEdit = Boolean(selectedGrn?._id && selectedGrn.status === "Draft");
      const response = await authenticatedFetch(`${API_URL}/grns${isEdit ? `/${selectedGrn._id}` : ""}`, {
        method: isEdit ? "PUT" : "POST",
        headers: { "Content-Type": "application/json", ...(isEdit ? {} : { "Idempotency-Key": crypto.randomUUID() }) },
        body: JSON.stringify({ poId: selectedPo, receiptDate, challanNumber, supplierInvoiceNumber, narration, lines }),
      });
      const body = await response.json().catch(() => ({}));
      if (!response.ok || !body.success) throw new Error(body.message || "Unable to save GRN.");
      const selectedLines = receiptLines.filter((line) => Number(line.paidBasicQuantity) > 0 || Number(line.freeBasicQuantity) > 0);
      setAllocationLines(selectedLines);
      setSelectedGrn({ ...body.record, invoicedPaidBasicQuantity: 0, invoicedFreeBasicQuantity: 0 });
      setTab("Details");
      resetDirty();
      onPreviewChangeClean?.();
      await loadRecords();
      if (approveAfterSave) {
        setLoading(true);
        try {
          const approvalResponse = await authenticatedFetch(`${API_URL}/grns/${encodeURIComponent(body.record._id)}/approve`, { method: "POST" });
          const approvalBody = await approvalResponse.json().catch(() => ({}));
          if (!approvalResponse.ok || !approvalBody.success) {
            throw new Error(approvalBody.message || "Unable to approve the saved GRN.");
          }
          setSelectedGrn(approvalBody.record);
          await Promise.all([loadRecords(), loadPurchaseOrders(masterFilters)]);
        } catch (approvalError) {
          await loadRecords();
          setError(`GRN draft ${body.record.grnNo || ""} was saved, but approval failed: ${approvalError.message || "Unknown approval error."}`);
        }
      }
    } catch (saveError) { setError(saveError.message || "Unable to save GRN."); }
    finally { setLoading(false); }
  };
  const action = async (name) => {
    if (!selectedGrn?._id) return;
    setLoading(true); setError("");
    try {
      const response = await authenticatedFetch(`${API_URL}/grns/${selectedGrn._id}/${name}`, { method: "POST" });
      const body = await response.json().catch(() => ({}));
      if (!response.ok || !body.success) throw new Error(body.message || `Unable to ${name} GRN.`);
      await Promise.all([loadRecords(), loadPurchaseOrders(masterFilters)]);
      setSelectedGrn(body.record); setTab("Details");
      resetDirty();
      onPreviewChangeClean?.();
    } catch (actionError) { setError(actionError.message || `Unable to ${name} GRN.`); }
    finally { setLoading(false); }
  };
  const convertApprovedGrn = async () => {
    const grnId = String(selectedGrn?._id || "");
    if (!grnId || grnConversionInFlight.current || typeof onConvertToPurchase !== "function") return;
    grnConversionInFlight.current = true;
    const sequence = ++grnConversionSequence.current;
    setConvertingGrnId(grnId);
    setError("");
    try {
      await onConvertToPurchase(grnId, () => sequence === grnConversionSequence.current);
    } catch (conversionError) {
      if (sequence === grnConversionSequence.current) {
        setError(conversionError.message || "Unable to convert this GRN to Purchase.");
      }
    } finally {
      if (sequence === grnConversionSequence.current) {
        grnConversionInFlight.current = false;
        setConvertingGrnId("");
      }
    }
  };
  const visibleRecords = records.filter((record) => {
    const status = String(record.status || "");
    const invoiceStatus = String(record.invoiceStatus || "Not invoiced");
    const supplier = String(record.supplierName || record.supplierCode || "");
    const searchText = [
      record.grnNo, record.poReference, record.supplierCode, supplier, record.challanNumber,
      record.supplierInvoiceNumber, record.companyName, record.godownName,
    ].join(" ").toLowerCase();
    return isWithinPreviewDateRange(record.receiptDate || "", filters.applied.fromDate, filters.applied.toDate)
      && (filters.applied.supplier === "All" || String(record.supplierCode || "") === filters.applied.supplier)
      && (filters.applied.company === "All" || String(record.companyCode || "") === filters.applied.company)
      && (filters.applied.godown === "All" || String(record.godownCode || "") === filters.applied.godown)
      && (filters.applied.approval === "All" || status === filters.applied.approval)
      && (filters.applied.invoice === "All" || invoiceStatus.toLowerCase() === filters.applied.invoice.toLowerCase())
      && searchText.includes(String(filters.applied.search || "").toLowerCase().trim());
  });
  const invoiceTotals = [...invoiceSummary.values()].reduce((totals, unitTotals) => ({
    received: totals.received + unitTotals.receivedPaid + unitTotals.receivedFree,
    invoiced: totals.invoiced + unitTotals.invoicedPaid + unitTotals.invoicedFree,
    pending: totals.pending + unitTotals.pendingPaid + unitTotals.pendingFree,
  }), { received: 0, invoiced: 0, pending: 0 });
  const conversionExpired = Boolean(
    selectedGrn && isPurchaseOrderExpired(poRecord?.expectedDeliveryDate, selectedGrn.receiptDate)
  );
  const displayInvoiceStatus = (record) => {
    if (record.status === "Draft") return "Awaiting Approval";
    if (record.status === "Cancelled") return "Cancelled / Not Eligible";
    const pending = Number(record.pendingInvoiceBasicQuantity || 0);
    if (record.status === "Approved" && pending > 0.000001) {
      return String(record.invoiceStatus || "").toLowerCase() === "partially invoiced"
        ? "Partially Invoiced · Pending"
        : "Pending Conversion";
    }
    return record.invoiceStatus || "Not invoiced";
  };
  const detailsInvoiceStatus = selectedGrn?.status === "Cancelled"
    ? "Cancelled / Not Eligible"
    : selectedGrn?.status === "Draft"
      ? "Awaiting Approval"
      : invoiceTotals.received <= 0.000001
        ? "No receipt quantities"
        : invoiceTotals.pending > 0.000001
          ? conversionExpired
            ? invoiceTotals.invoiced > 0.000001 ? "Partially Invoiced · Not Eligible" : "Expired / Not Eligible"
            : invoiceTotals.invoiced > 0.000001 ? "Partially Invoiced · Pending" : "Pending Conversion"
          : "Fully Invoiced";
  const canConvertGrn = selectedGrn?.status === "Approved"
    && invoiceTotals.pending > 0.000001
    && !conversionExpired
    && typeof onConvertToPurchase === "function";
  const grnHeaderFields = selectedGrn ? [
    { label: "GRN Number", value: selectedGrn.grnNo },
    { label: "Receipt Date", value: selectedGrn.receiptDate },
    { label: "PO Number", value: poRecord ? poReference(poRecord) : "" },
    { label: "Godown", value: poRecord?.godownName || poRecord?.godownCode },
    { label: "Company", value: poRecord?.companyName || poRecord?.companyCode },
    { label: "Supplier", value: poRecord?.supplierName || selectedGrn.supplierCode },
    { label: "Delivery Challan", value: selectedGrn.challanNumber },
    { label: "Supplier Invoice", value: selectedGrn.supplierInvoiceNumber },
    { label: "Narration", value: selectedGrn.narration },
  ] : [];

  if (disabled) return <PreviewNotice>GRN is disabled by server feature activation. No transactional data is displayed.</PreviewNotice>;
  return (
    <div className={`native-preview-page grn-preview-page ${tab === "Entry" ? "purchase-preview-page" : "erp-transaction-list-page"} sales-invoice-modern`} onChangeCapture={() => { if (tab === "Entry") markDirty(); }}>
      {error && <div className="native-preview-notice" role="alert" data-testid="grn-error">{error}</div>}
      {tab === "List" && <PageHeader eyebrow="Track supplier receipts" title="Goods Receipt Note List" badges={[{label:"GRNs",value:records.length}]} actions={<><button type="button" className="native-btn secondary" disabled={loading} onClick={()=>void loadRecords()}><RefreshCw size={14}/>Refresh</button><button type="button" className="native-btn primary" onClick={openNew}><Plus size={14}/>New GRN</button></>} />}
      {tab === "List" && <>
        <SearchFilterToolbar filters={filters} placeholder="Search GRN, PO, supplier or challan">
          <Field label="From Date" value={filters.draft.fromDate} type="date" onChange={(value)=>filters.update("fromDate",value)}/>
          <Field label="To Date" value={filters.draft.toDate} type="date" onChange={(value)=>filters.update("toDate",value)}/>
          <label className="native-field"><span>Supplier</span><select value={filters.draft.supplier} onChange={(event)=>filters.update("supplier",event.target.value)}><option value="All">All</option>{masterLookups.suppliers.map((supplier)=><option key={supplier.accountCode} value={supplier.accountCode}>{supplier.accountName} ({supplier.accountCode})</option>)}</select></label>
          <label className="native-field"><span>Company</span><select value={filters.draft.company} onChange={(event)=>filters.update("company",event.target.value)}><option value="All">All</option>{masterLookups.companies.map((company)=><option key={company.companyCode} value={company.companyCode}>{company.companyName}</option>)}</select></label>
          <label className="native-field"><span>Godown</span><select value={filters.draft.godown} onChange={(event)=>filters.update("godown",event.target.value)}><option value="All">All</option>{masterLookups.godowns.map((godown)=><option key={godown.godownCode} value={godown.godownCode}>{godown.godownName}</option>)}</select></label>
          <Field label="Status" value={filters.draft.approval} options={["All","Draft","Approved","Cancelled"]} onChange={(value)=>filters.update("approval",value)}/>
          <Field label="Invoice" value={filters.draft.invoice} options={["All","Not invoiced","Partially invoiced","Fully invoiced"]} onChange={(value)=>filters.update("invoice",value)}/>
        </SearchFilterToolbar>
        {masterLookupError && <div className="native-preview-notice" role="alert">{masterLookupError}</div>}
        {loading && <div role="status">Loading Goods Receipt Notes…</div>}
        <div className="grn-list-grid"><NativeGrid columns={["GRN","Date","PO","Supplier","Company / Godown","Received Paid / Free","Pending Invoice Qty","GRN Status","Invoice Status"]}
          columnTitles={["GRN number","Receipt date","Purchase Order reference","Supplier name","Company and godown","Received paid and free quantities","Total uninvoiced quantity in basic units","GRN approval status","Invoice progress and pending-conversion state"]}
          rows={visibleRecords.map((record) => [
            record.grnNo || record._id, record.receiptDate || "", record.poReference || String(record.poId || ""),
            record.supplierName || record.supplierCode || "", `${record.companyName || record.companyCode || ""} / ${record.godownName || record.godownCode || ""}`,
            `${record.receivedPaidBasicQuantity || 0} / ${record.receivedFreeBasicQuantity || 0}`,
            record.pendingInvoiceBasicQuantity || 0, <Status value={record.status || ""}/>, <Status value={displayInvoiceStatus(record)}/>,
          ])}
          cellTitles={visibleRecords.map((record) => [
            record.grnNo || record._id,
            record.receiptDate || "",
            record.poReference || String(record.poId || ""),
            record.supplierName || record.supplierCode || "",
            `${record.companyName || record.companyCode || ""} / ${record.godownName || record.godownCode || ""}`,
            `${record.receivedPaidBasicQuantity || 0} paid / ${record.receivedFreeBasicQuantity || 0} free, in basic units`,
            "Total pending paid and free quantity. Exact conversion eligibility is revalidated by the existing server action.",
            record.status || "",
            record.status === "Approved" && Number(record.pendingInvoiceBasicQuantity || 0) > 0.000001
              ? "Pending invoice quantities are shown; the existing server action revalidates purchase eligibility."
              : record.invoiceStatus || "Not invoiced",
          ])}
          actions onView={(index) => void openRecord(visibleRecords[index], false)}
          onEdit={(index) => void openRecord(visibleRecords[index], true)}
          canEditRow={(index) => visibleRecords[index]?.status === "Draft"}
          viewLabel="View GRN"
          editLabel="Edit GRN"
          pageSize /></div>
      </>}
      {tab === "Entry" && <div className="purchase-billing-page purchase-invoice-compact native-feature-preview grn-entry-page">
        <div className="purchase-billing-card">
          <header className="purchase-billing-header grn-form-header">
            <div className="purchase-billing-title-wrap"><h2>Goods Receipt Note</h2><span className="purchase-billing-badge">{selectedGrn?.status || "New"}</span></div>
            <div className="purchase-billing-header-actions">
              {(!selectedGrn || selectedGrn.status === "Draft") && <button type="button" className="purchase-header-btn purchase-header-save-invoice" disabled={loading} onClick={()=>void save(false)}><Save size={14}/>{loading ? "Saving…" : selectedGrn ? "Update Draft" : "Save Draft"}</button>}
              {(!selectedGrn || selectedGrn.status === "Draft") && <button type="button" className="native-btn primary" disabled={loading} onClick={()=>void save(true)}><Save size={14}/>Save &amp; Approve</button>}
              <button type="button" className="erp-form-cancel-button" disabled={loading} onClick={()=>requestCancel(()=>{resetDirty();setTab("List");},{saving:loading})}><X size={14}/>Back to List</button>
            </div>
          </header>
          <section className="purchase-billing-section purchase-header-section">
            <div className="purchase-section-heading"><div className="purchase-section-title"><span className="purchase-section-dot"/><h3>GRN Header</h3></div></div>
            <div className="purchase-header-grid grn-header-grid">
              <div className="labeled-input"><label>GRN Number</label><input className="erp-input" value={selectedGrn?.grnNo || "Assigned on save"} readOnly/></div>
              <div className="labeled-input"><label>Receipt Date</label><input className="erp-input" type="date" value={receiptDate} disabled={Boolean(selectedGrn && selectedGrn.status !== "Draft")} onChange={(event)=>setReceiptDate(event.target.value)} /></div>
              <div className="labeled-input"><label>Purchase Order Number *</label>
                <div className="grn-po-search-row">
                  <input data-testid="grn-po-reference" aria-label="Purchase Order number" className="erp-input" value={poSearch} readOnly={Boolean(selectedPo)} disabled={poLoading || loading || Boolean(selectedGrn)} placeholder="Enter PO Number"
                    onChange={(event)=>setPoSearch(event.target.value)}
                    onKeyDown={(event)=>{if(event.key==="Enter"&&!selectedPo){event.preventDefault();void searchPurchaseOrder();}}}/>
                  <button type="button" className="native-btn secondary" aria-label={selectedPo ? "Change Purchase Order" : "Search eligible Purchase Orders"} title={selectedPo ? "Change Purchase Order" : "Search eligible Purchase Orders"} disabled={poLoading || loading || Boolean(selectedGrn)} onClick={openPoPicker}><Search size={14}/></button>
                </div>
              </div>
              <div className="labeled-input"><label>Supplier</label><select className="erp-select" aria-label="Supplier" value={masterFilters.supplierCode} disabled={masterLoading || poLoading || loading || Boolean(selectedPo) || Boolean(selectedGrn)} onChange={(event)=>updateMasterFilter("supplierCode",event.target.value)}><option value="">{masterLoading ? "Loading suppliers…" : "Select supplier"}</option>{poRecord?.supplierCode && !masterLookups.suppliers.some((supplier)=>supplier.accountCode === poRecord.supplierCode) && <option value={poRecord.supplierCode}>{poRecord.supplierName || poRecord.supplierCode} ({poRecord.supplierCode})</option>}{masterLookups.suppliers.map((supplier)=><option key={supplier.accountCode} value={supplier.accountCode}>{supplier.accountName} ({supplier.accountCode})</option>)}</select></div>
              <div className="labeled-input"><label>Company</label><select className="erp-select" aria-label="Company" value={masterFilters.companyCode} disabled={masterLoading || poLoading || loading || Boolean(selectedPo) || Boolean(selectedGrn)} onChange={(event)=>updateMasterFilter("companyCode",event.target.value)}><option value="">{masterLoading ? "Loading companies…" : "Select company"}</option>{poRecord?.companyCode && !masterLookups.companies.some((company)=>company.companyCode === poRecord.companyCode) && <option value={poRecord.companyCode}>{poRecord.companyName || poRecord.companyCode} ({poRecord.companyCode})</option>}{masterLookups.companies.map((company)=><option key={company.companyCode} value={company.companyCode}>{company.companyName} ({company.companyCode})</option>)}</select></div>
              <div className="labeled-input"><label>Godown</label><select className="erp-select" aria-label="Godown" value={masterFilters.godownCode} disabled={masterLoading || poLoading || loading || Boolean(selectedPo) || Boolean(selectedGrn)} onChange={(event)=>updateMasterFilter("godownCode",event.target.value)}><option value="">{masterLoading ? "Loading godowns…" : "Select godown"}</option>{poRecord?.godownCode && !masterLookups.godowns.some((godown)=>godown.godownCode === poRecord.godownCode) && <option value={poRecord.godownCode}>{poRecord.godownName || poRecord.godownCode} ({poRecord.godownCode})</option>}{masterLookups.godowns.map((godown)=><option key={godown.godownCode} value={godown.godownCode}>{godown.godownName} ({godown.godownCode})</option>)}</select></div>
              <div className="labeled-input"><label>GRN Series</label><input className="erp-input" value={selectedGrn?.series || "GRN"} readOnly/></div>
              <div className="labeled-input"><label>PO Date</label><input className="erp-input" value={poRecord?.poDate || ""} readOnly/></div>
              <div className="labeled-input"><label>Delivery Challan</label><input className="erp-input" value={challanNumber} disabled={Boolean(selectedGrn && selectedGrn.status !== "Draft")} onChange={(event)=>setChallanNumber(event.target.value)}/></div>
              <div className="labeled-input"><label>Supplier Invoice</label><input className="erp-input" value={supplierInvoiceNumber} disabled={Boolean(selectedGrn && selectedGrn.status !== "Draft")} onChange={(event)=>setSupplierInvoiceNumber(event.target.value)}/></div>
              <div className="labeled-input grn-narration-field"><label>Narration</label><input className="erp-input" value={narration} disabled={Boolean(selectedGrn && selectedGrn.status !== "Draft")} onChange={(event)=>setNarration(event.target.value)}/></div>
            </div>
          </section>
        {masterLookupError && <div className="native-preview-notice" role="alert">{masterLookupError}</div>}
        {masterLoading && <div role="status" data-testid="grn-master-loading">Loading Supplier, Company and Godown masters…</div>}
        {poLoading && <div role="status" data-testid="grn-po-loading">Loading eligible Purchase Orders…</div>}
        {loading && selectedPo && <div role="status" data-testid="grn-detail-loading">Loading Purchase Order lines…</div>}
          <section className="purchase-billing-section purchase-product-section grn-receipt-grid-section">
            <div className="purchase-section-heading"><div className="purchase-section-title"><span className="purchase-section-dot"/><h3>Product Receipt</h3></div></div>
            <div className="product-entry-container purchase-product-scroll grn-product-scroll">
              <div className="grn-product-table-width">
                <table className="product-entry-table purchase-product-table grn-product-entry-table">
                  <thead><tr>{["Sr.","Product (Code - Name)","Batch","Unit","Ordered Paid","Ordered Free","Prev. Received Paid","Prev. Received Free","Pending Paid","Pending Free","Received Paid","Received Free","MRP","PO Unit / Pack","Expiry Date","Remarks"].map((column)=><th key={column}>{column}</th>)}</tr></thead>
                  <tbody>
                    {receiptLines.map((line,index)=><tr key={line.poLineId || line.sr}>
                      <td>{index+1}</td>
                      <td title={`${line.productCode} - ${line.productName}`}>{`${line.productCode} - ${line.productName}`}</td>
                      <td>{line.batchNo || "—"}</td>
                      <td>{line.basicUnit}</td>
                      <td className="numeric">{line.orderedPaid}</td>
                      <td className="numeric">{line.orderedFree}</td>
                      <td className="numeric">{line.receivedPaid}</td>
                      <td className="numeric">{line.receivedFree}</td>
                      <td className="numeric">{line.pendingPaid}</td>
                      <td className="numeric">{line.pendingFree}</td>
                      <td><input key={`paid-${index}`} data-testid={`grn-paid-${index}`} aria-label={`Received paid quantity ${line.productCode}`} className="erp-input numeric" type="number" min="0" max={line.pendingPaid} step="any" disabled={loading || Boolean(selectedGrn && selectedGrn.status !== "Draft")} value={line.paidBasicQuantity} onChange={(event)=>setReceiptLines((current)=>current.map((row,i)=>i===index?{...row,paidBasicQuantity:event.target.value}:row))}/></td>
                      <td><input key={`free-${index}`} data-testid={`grn-free-${index}`} aria-label={`Received free quantity ${line.productCode}`} className="erp-input numeric" type="number" min="0" max={line.pendingFree} step="any" disabled={loading || Boolean(selectedGrn && selectedGrn.status !== "Draft")} value={line.freeBasicQuantity} onChange={(event)=>setReceiptLines((current)=>current.map((row,i)=>i===index?{...row,freeBasicQuantity:event.target.value}:row))}/></td>
                      <td className="numeric">{line.mrp}</td>
                      <td>{`${line.unit} × ${line.unitFactor} (${line.boxPack}/${line.inboxPack})`}</td>
                      <td>{line.expiryDate || "—"}</td>
                      <td title={line.remarks || undefined}>{line.remarks || ""}</td>
                    </tr>)}
                    {!receiptLines.length && <tr><td className="grn-grid-empty" colSpan={16} role="status">Enter or select an eligible Purchase Order to load products.</td></tr>}
                  </tbody>
                </table>
              </div>
            </div>
          </section>
          <section className="purchase-billing-section purchase-summary-section grn-entry-summary">
            <div className="purchase-summary-heading"><div className="purchase-section-title"><span className="purchase-section-dot"/><h3>GRN Summary</h3></div></div>
            <div className="grn-summary-scroll"><div className="summary-bar purchase-summary-grid">
              <div>Product Lines: <span className="amount">{receiptLines.length}</span></div>
              <div>Ordered Paid: <span className="amount">{formatByUnit("orderedPaid")}</span></div>
              <div>Ordered Free: <span className="amount">{formatByUnit("orderedFree")}</span></div>
              <div>Previous Received: <span className="amount">P: {formatByUnit("receivedPaid")} / F: {formatByUnit("receivedFree")}</span></div>
              <div>Pending Paid: <span className="amount">{formatByUnit("pendingPaid")}</span></div>
              <div>Pending Free: <span className="amount">{formatByUnit("pendingFree")}</span></div>
              <div>Received Paid: <span className="amount">{formatByUnit("currentPaid")}</span></div>
              <div>Received Free: <span className="amount">{formatByUnit("currentFree")}</span></div>
            </div></div>
          </section>
        </div>
      </div>}
      {poPickerOpen && createPortal(
        <div className="grn-po-picker-backdrop" onMouseDown={(event)=>{if(event.target===event.currentTarget)closePoPicker();}} onKeyDown={(event)=>{if(event.key==="Escape")closePoPicker();}}>
          <section className="grn-po-picker" role="dialog" aria-modal="true" aria-labelledby="grn-po-picker-title">
            <header><h2 id="grn-po-picker-title">Select Eligible Purchase Order</h2><button type="button" aria-label="Close Purchase Order search" title="Close" disabled={Boolean(selectingPoId)} onClick={closePoPicker}><X size={16}/></button></header>
            <div className="grn-po-picker-filters">
              <label><span>Supplier</span><select disabled={Boolean(selectingPoId)} value={poPickerFilters.supplierCode} onChange={event=>updatePickerFilter("supplierCode",event.target.value)}><option value="">All suppliers</option>{masterLookups.suppliers.map(supplier=><option key={supplier.accountCode} value={supplier.accountCode}>{supplier.accountName} ({supplier.accountCode})</option>)}</select></label>
              <label><span>Company</span><select disabled={Boolean(selectingPoId)} value={poPickerFilters.companyCode} onChange={event=>updatePickerFilter("companyCode",event.target.value)}><option value="">All companies</option>{masterLookups.companies.map(company=><option key={company.companyCode} value={company.companyCode}>{company.companyName}</option>)}</select></label>
              <label><span>Godown</span><select disabled={Boolean(selectingPoId)} value={poPickerFilters.godownCode} onChange={event=>updatePickerFilter("godownCode",event.target.value)}><option value="">All godowns</option>{masterLookups.godowns.map(godown=><option key={godown.godownCode} value={godown.godownCode}>{godown.godownName}</option>)}</select></label>
            </div>
            <label className="grn-po-picker-search"><Search size={15}/><input autoFocus aria-label="Search Purchase Orders" disabled={Boolean(selectingPoId)} value={poPickerSearch} onChange={(event)=>updatePickerSearch(event.target.value)} placeholder="Search PO number, supplier, date, company or godown"/></label>
            {error && <div className="grn-po-picker-error" role="alert">{error}</div>}
            <div className="grn-po-picker-columns"><span>PO Number / Dates</span><span>Supplier</span><span>Company / Godown</span><span>Pending Paid / Free</span><span>Action</span></div>
            <div className="grn-po-picker-results">
              {matchingPurchaseOrders.map((po)=><div className="grn-po-picker-row" key={String(po._id)} aria-busy={selectingPoId === String(po._id)}>
                <span><strong>{poReference(po)}</strong><small>PO {po.poDate || "—"} · Expected {po.expectedDeliveryDate || "—"}</small></span>
                <span>{po.supplierName || po.supplierCode || "—"}</span>
                <span>{po.companyName || po.companyCode || "—"} / {po.godownName || po.godownCode || "—"}</span>
                <span>{purchaseOrderPendingSummary(po)}</span>
                <button type="button" className="grn-po-picker-select" aria-label={`Select Purchase Order ${poReference(po)}`} disabled={Boolean(selectingPoId)} onClick={()=>void selectPo(String(po._id),{lookupFilters:poPickerFilters,fromPicker:true})}>{selectingPoId === String(po._id) ? "Selecting…" : "Select"}</button>
              </div>)}
              {!matchingPurchaseOrders.length && <div className="grn-po-picker-empty" role={poLoading ? "status" : "note"}>{poLoading ? "Loading eligible Purchase Orders…" : "No eligible Purchase Orders match these filters."}</div>}
            </div>
            <footer className="grn-po-picker-footer"><button type="button" className="native-btn secondary" disabled={Boolean(selectingPoId)} onClick={closePoPicker}>Close</button></footer>
          </section>
        </div>,
        document.body
      )}
      {tab === "Details" && selectedGrn && <div className="purchase-billing-page purchase-invoice-compact native-feature-preview grn-details-page"><div className="purchase-billing-card">
        <header className="purchase-billing-header grn-details-header">
          <div className="purchase-billing-title-wrap grn-details-title-wrap">
            <h2>GRN Details</h2>
            <div className="grn-details-statuses">
              <span className="purchase-billing-badge">{selectedGrn.grnNo || selectedGrn._id}</span>
              <Status value={selectedGrn.status || ""}/>
              <Status value={detailsInvoiceStatus}/>
            </div>
          </div>
          <div className="purchase-billing-header-actions">
            {selectedGrn.status === "Draft" && <button type="button" className="native-btn secondary" disabled={loading} onClick={()=>void openRecord(selectedGrn, true)}><Pencil size={14}/>Edit GRN</button>}
            {selectedGrn.status === "Draft" && <button type="button" className="native-btn approve-action" disabled={loading} onClick={()=>action("approve")}>Approve</button>}
            {selectedGrn.status !== "Cancelled" && <button type="button" className="erp-form-cancel-button" disabled={loading} onClick={()=>action("cancel")}>Cancel GRN</button>}
            {canConvertGrn && <button type="button" className="native-btn primary" title="The existing server action revalidates Purchase conversion eligibility." disabled={loading || convertingGrnId === String(selectedGrn._id)} onClick={()=>void convertApprovedGrn()}>{convertingGrnId === String(selectedGrn._id) ? "Opening Purchase…" : "Convert to Purchase"}</button>}
            <button type="button" className="native-btn secondary" disabled={Boolean(convertingGrnId)} onClick={()=>setTab("List")}>Back to List</button>
          </div>
        </header>
        <section className="purchase-billing-section grn-details-header-section">
          <div className="purchase-section-heading"><div className="purchase-section-title"><span className="purchase-section-dot"/><h3>GRN Header</h3></div></div>
          <div className="purchase-header-grid grn-details-header-grid">
            {grnHeaderFields.map(({label,value})=><div className={`labeled-input ${label === "Narration" ? "grn-details-narration" : ""}`} key={label}>
              <label>{label}</label><input className="erp-input" value={value || ""} placeholder="—" readOnly title={String(value || "")}/>
            </div>)}
          </div>
        </section>
        <section className="purchase-billing-section purchase-product-section grn-details-grid">
          <div className="purchase-section-heading"><div className="purchase-section-title"><span className="purchase-section-dot"/><h3>Product Details</h3></div></div>
          <NativeGrid columns={["Sr.","Product Code","Product Name","Basic Unit","PO Unit / Pack","PO Batch Ref.","MRP","Expiry Date","Ordered Paid","Ordered Free","Previously Received Paid","Previously Received Free","Pending Receipt Paid","Pending Receipt Free","GRN Received Paid","GRN Received Free","Invoiced Paid","Invoiced Free","Pending Invoice Paid","Pending Invoice Free","Remarks"]}
          columnTitles={["Row number","Product code","Product name","Basic unit","Purchase Order unit and pack conversion","Purchase Order batch reference","Maximum retail price","Product expiry date","Ordered paid quantity","Ordered free quantity","Previously received paid quantity","Previously received free quantity","Pending receipt paid quantity","Pending receipt free quantity","GRN received paid quantity","GRN received free quantity","Already invoiced paid quantity","Already invoiced free quantity","Pending invoice paid quantity","Pending invoice free quantity","Remarks"]}
          rows={allocationLines.map((line)=>[
            line.sr,line.productCode,line.productName,line.basicUnit,`${line.unit} × ${line.unitFactor} (${line.boxPack}/${line.inboxPack})`,line.batchNo,line.mrp,line.expiryDate,line.orderedPaid,line.orderedFree,
            Math.max(0,Number(line.receivedPaid || 0)-Number(line.paidBasicQuantity || 0)),
            Math.max(0,Number(line.receivedFree || 0)-Number(line.freeBasicQuantity || 0)),
            line.pendingPaid,line.pendingFree,line.paidBasicQuantity,line.freeBasicQuantity,
            line.invoicedPaidBasicQuantity || 0,line.invoicedFreeBasicQuantity || 0,
            Math.max(0,Number(line.paidBasicQuantity || 0)-Number(line.invoicedPaidBasicQuantity || 0)),
            Math.max(0,Number(line.freeBasicQuantity || 0)-Number(line.invoicedFreeBasicQuantity || 0)),
            line.remarks,
          ])}
          cellTitles={allocationLines.map((line)=>[
            String(line.sr || ""),
            line.productCode || "",
            line.productName || "",
            line.basicUnit || "",
            `${line.unit} × ${line.unitFactor} (${line.boxPack}/${line.inboxPack})`,
            line.batchNo || "",
            String(line.mrp ?? ""),
            line.expiryDate || "",
            String(line.orderedPaid ?? ""),
            String(line.orderedFree ?? ""),
            String(Math.max(0,Number(line.receivedPaid || 0)-Number(line.paidBasicQuantity || 0))),
            String(Math.max(0,Number(line.receivedFree || 0)-Number(line.freeBasicQuantity || 0))),
            String(line.pendingPaid ?? ""),
            String(line.pendingFree ?? ""),
            String(line.paidBasicQuantity ?? ""),
            String(line.freeBasicQuantity ?? ""),
            String(line.invoicedPaidBasicQuantity || 0),
            String(line.invoicedFreeBasicQuantity || 0),
            String(Math.max(0,Number(line.paidBasicQuantity || 0)-Number(line.invoicedPaidBasicQuantity || 0))),
            String(Math.max(0,Number(line.freeBasicQuantity || 0)-Number(line.invoicedFreeBasicQuantity || 0))),
            line.remarks || "",
          ])} pageSize/>
        </section>
        <section className="purchase-billing-section purchase-summary-section grn-details-quantity-summary">
          <div className="purchase-summary-heading"><div className="purchase-section-title"><span className="purchase-section-dot"/><h3>GRN Summary</h3></div></div>
          <div className="grn-details-summary-scroll"><div className="grn-details-summary-grid">
            <div>Product Lines <strong>{allocationLines.length}</strong></div>
            <div>Received Paid <strong>{formatInvoiceByUnit("receivedPaid")}</strong></div>
            <div>Received Free <strong>{formatInvoiceByUnit("receivedFree")}</strong></div>
            <div>Invoiced Paid <strong>{formatInvoiceByUnit("invoicedPaid")}</strong></div>
            <div>Invoiced Free <strong>{formatInvoiceByUnit("invoicedFree")}</strong></div>
            <div>Pending Invoice Paid <strong>{formatInvoiceByUnit("pendingPaid")}</strong></div>
            <div>Pending Invoice Free <strong>{formatInvoiceByUnit("pendingFree")}</strong></div>
          </div></div>
        </section>
      </div></div>}
      {exitDialog}
    </div>
  );
}

export default function FeaturePreview({
  feature,
  distributorId,
  firmId,
  view = "entry",
  canPrintPurchaseOrder = false,
  canExportPurchaseOrder = false,
  onConvertGrnToPurchase,
  onPreviewChangeClean,
  onPurchaseOrderSaved,
}) {
  if (feature === "Mobile Order Billing") return <MobileOrderBilling key={`${feature}-${view}`} view={view} />;
  if (feature === "Purchase Order") return <PurchaseOrder key={`${feature}-${view}`} view={view} distributorId={distributorId} firmId={firmId} canPrint={canPrintPurchaseOrder} canExport={canExportPurchaseOrder} onSaved={onPurchaseOrderSaved} />;
  if (feature === "Goods Receipt Note") return <GoodsReceiptNote key={`${feature}-${view}`} view={view} onConvertToPurchase={onConvertGrnToPurchase} onPreviewChangeClean={onPreviewChangeClean} />;
  if (feature === "Reorder Planning") return <ReorderPlanning key={`${feature}-${view}`} view={view} distributorId={distributorId} firmId={firmId} />;
  if (feature === "Collection Reconciliation") return <CollectionReconciliation key={feature} />;
  if (feature === "Physical Stock Reconciliation") return <PhysicalStockReconciliation key={`${feature}-${view}`} view={view} distributorId={distributorId} firmId={firmId} />;
  if (feature === "Product Profitability" || feature === "Customer Profitability") return <ProfitabilityReports key={`${feature}-${view}`} feature={feature}/>;
  return null;
}
