import React, { useEffect, useState } from "react";
import { useFormExitGuard } from "../../components/UnsavedChangesDialog";
import {
  ChevronLeft, ChevronRight, Eye, FileText, Plus, Trash2, Printer, RefreshCw, Save, X, Pencil,
} from "lucide-react";
import "./FeaturePreview.css";

const previewRows = {
  mobile: [
    ["MO-2601","18-Dec-2026","Rahul Patil","C0012","Shree Kirana Mart","Pune","Tata Consumer","48","₹18,640","Demo: Stock review","Demo: Ready","Demo: Not submitted","—"],
    ["MO-2602","18-Dec-2026","Neha Singh","C0084","Om Foods","Nagpur","Nestle","72","₹24,880","Demo: Stock review","Demo: Ready","Demo: Not submitted","—"],
    ["MO-2603","18-Dec-2026","Rahul Patil","C0131","Aarti Stores","Pune","HUL","36","₹11,920","Demo: Stock review","Demo: Review required","Demo: Not submitted","—"],
  ],
};

const purchaseOrderLines = [
  ["1","P001","Parle-G Gold","PCS","120","15.00","240","0","12.75","2%","18%","₹3,069"],
  ["2","P002","Lay's Classic","PCS","72","20.00","144","0","18.20","1%","18%","₹2,615"],
];

const goodsReceiptLines = [
  ["1","Parle-G Gold","PCS","B2401","15.00","2027-06-30","240","0","240","240","238","2","0","12.75","₹3,034"],
  ["2","Lay's Classic","PCS","B2408","20.00","2027-05-31","144","0","144","144","144","0","0","18.20","₹2,621"],
];

const previewFilterDefaults = {
  order: { fromDate: "2026-12-01", toDate: "2026-12-18", salesman: "All", customer: "All", area: "All", company: "All", godown: "All", validation: "All", billing: "All", search: "" },
  purchaseOrder: { fromDate: "2026-12-01", toDate: "2026-12-18", supplier: "All", approval: "All", fulfillment: "All", search: "" },
  goodsReceipt: { fromDate: "2026-12-01", toDate: "2026-12-18", supplier: "All", approval: "All", match: "All", search: "" },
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
        return;
      }
    }
    setError("");
    setApplied({ ...draft });
  };

  const clear = () => {
    setDraft(defaults);
    setApplied(defaults);
    setError("");
  };

  return { draft, applied, update, apply, clear, error };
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

function PageHeader({ eyebrow, title, actions, icon = null }) {
  return (
    <header className="ts-sales-page-header">
      <div>
        <span className="sales-invoice-heading-icon" aria-hidden="true">{icon || <FileText size={16}/>}</span>
        <h1>{title}</h1>
        <p>{eyebrow}</p>
      </div>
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

function NativeGrid({ title, columns, rows, selectable = false, selected = [], onToggleRow, onToggleAll, actions = false, onView, onEdit, pageSize = false, getRowKey }) {
  const [page, setPage] = useState(1);
  const initialPageSize = typeof pageSize === "number" && pageSize > 0 ? pageSize : 10;
  const [rowsPerPage, setRowsPerPage] = useState(initialPageSize);
  useEffect(() => setPage(1), [rows.length]);

  const pageCount = pageSize ? Math.max(1, Math.ceil(rows.length / rowsPerPage)) : 1;
  const currentPage = Math.min(page, pageCount);
  const startIndex = pageSize ? (currentPage - 1) * rowsPerPage : 0;
  const endIndex = pageSize ? Math.min(startIndex + rowsPerPage, rows.length) : rows.length;
  const visibleRows = pageSize ? rows.slice(startIndex, endIndex) : rows;
  const displayTitle = String(title || "").replace(/\s+[—-]\s+(Illustrative|Preview)$/i, "");
  const rowKeys = visibleRows.map((row, index) => getRowKey?.(row, startIndex + index) ?? startIndex + index);
  const allVisibleSelected = rowKeys.length > 0 && rowKeys.every((key) => selected.includes(key));
  return (
    <>
      {title && (
        <div className="native-grid-toolbar ts-reference-list-toolbar">
          <strong>{displayTitle}</strong>
          <span className="native-grid-record-count">{rows.length} {rows.length === 1 ? "record" : "records"}</span>
        </div>
      )}
      <section className="native-grid-card ts-grid-card">
      <div className="native-grid-scroll ts-grid-scroll">
        <table className="native-grid ts-sales-grid">
          <thead>
            <tr>
              {selectable && <th className="selection-col"><input type="checkbox" aria-label="Select visible rows" checked={allVisibleSelected} onChange={() => onToggleAll?.(rowKeys)}/></th>}
              {columns.map((column) => <th key={column} className={/Amount|Qty|Value|Gross|Net|Margin|Difference|Rate/.test(column)?"numeric":""}>{column}</th>)}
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
                    <td key={cellIndex} className={/Amount|Qty|Qty\.|Value|Gross|Net|Margin|Difference|Rate/.test(columns[cellIndex] || "") ? "numeric" : ""}>
                      {/^(Ready|Pending|Approved|Rejected|Completed|Failed|Low Stock|Review|Matched|Success|In Progress|Critical|High|Normal|Closed|Verified|Unverified|Counted|Not Counted|Explicit Zero|Shortage|Excess)$/.test(String(cell)) || /^(Demo|Preview|Illustrative)\s*:/i.test(String(cell)) ? <Status value={cell}/> : cell}
                    </td>
                  ))}
                  {actions && (
                    <td className="actions-col">
                      <div className="native-row-actions ts-row-actions">
                        {onView && <button type="button" className="view" title="View details" aria-label="View details" onClick={() => onView(rowNumber)}><Eye size={15}/></button>}
                        {onEdit && <button type="button" className="edit" title="Edit preview" aria-label="Edit preview" onClick={() => onEdit(rowNumber)}><Pencil size={14}/></button>}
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
          <span>Showing {rows.length === 0 ? 0 : startIndex + 1}–{endIndex} of {rows.length} records</span>
          <div className="native-pagination-wrap">
            <label className="native-page-size">Rows
              <select value={rowsPerPage} onChange={(event) => { setRowsPerPage(Number(event.target.value)); setPage(1); }}>
                {[10, 25, 50].map((size) => <option key={size} value={size}>{size}</option>)}
              </select>
            </label>
            <div className="native-pagination">
              <button type="button" aria-label="Previous page" disabled={currentPage <= 1} onClick={() => setPage((value) => Math.max(1, value - 1))}><ChevronLeft size={15}/></button>
              <span>Page {currentPage} of {pageCount}</span>
              <button type="button" aria-label="Next page" disabled={currentPage >= pageCount} onClick={() => setPage((value) => Math.min(pageCount, value + 1))}><ChevronRight size={15}/></button>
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
  const selectedQty=selectedOrders.reduce((total,row)=>total+Number(row[7]||0),0);
  const selectedAmount=selectedOrders.reduce((total,row)=>total+Number(String(row[8]||"0").replace(/[^\d.]/g,"")),0);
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
      <PageHeader eyebrow="Sales" title="Mobile Order Billing" actions={<><button type="button" className="native-btn secondary" disabled title="Mobile order source is unavailable"><RefreshCw size={14}/>Refresh unavailable</button><button type="button" className="native-btn primary" disabled={!selectedOrders.length} onClick={()=>setDialog("billing")}>Review Invoice Preview</button></>}/>
      <PreviewNotice/>
      <Tabs tabs={["Orders","Bulk Conversion"]} current={tab} onChange={setTab}/>
      {tab==="Orders"?<>
        <FilterBar onApply={filters.apply} onClear={filters.clear} error={filters.error}>
          <Field label="From Date" value={filters.draft.fromDate} type="date" onChange={(value)=>filters.update("fromDate",value)}/>
          <Field label="To Date" value={filters.draft.toDate} type="date" onChange={(value)=>filters.update("toDate",value)}/>
          <Field label="Salesman" value={filters.draft.salesman} options={["All","Rahul Patil","Neha Singh"]} onChange={(value)=>filters.update("salesman",value)}/>
          <Field label="Customer" value={filters.draft.customer} options={["All","C0012","C0084","C0131"]} onChange={(value)=>filters.update("customer",value)}/>
          <Field label="Area" value={filters.draft.area} options={["All","Pune","Nagpur"]} onChange={(value)=>filters.update("area",value)}/>
          <Field label="Company" value={filters.draft.company} options={["All","Tata Consumer","Nestle","HUL"]} onChange={(value)=>filters.update("company",value)}/>
          <Field label="Godown" value={filters.draft.godown} options={["All","Main Godown","Market Yard"]} onChange={(value)=>filters.update("godown",value)}/>
          <Field label="Validation" value={filters.draft.validation} options={["All","Ready","Review required"]} onChange={(value)=>filters.update("validation",value)}/>
          <Field label="Billing Status" value={filters.draft.billing} options={["All","Not submitted"]} onChange={(value)=>filters.update("billing",value)}/>
          <Field label="Search order/customer" value={filters.draft.search} onChange={(value)=>filters.update("search",value)}/>
        </FilterBar>
        <Summary items={[{label:"Illustrative Orders",value:filteredOrders.length},{label:"Not Submitted",value:filteredOrders.filter((row)=>row[11].includes("Not submitted")).length},{label:"Review Required",value:filteredOrders.filter((row)=>row[10].includes("Review required")).length}]}/>
        <NativeGrid title="Mobile Orders — Illustrative" columns={["Order","Date","Salesman","Customer Code","Customer","Area","Company","Qty","Amount","Stock","Validation","Billing","Invoice"]} rows={filteredOrders} selectable selected={selected} getRowKey={(row)=>row[0]} onToggleRow={(orderId)=>setSelected((items)=>items.includes(orderId)?items.filter((item)=>item!==orderId):[...items,orderId])} onToggleAll={toggleAll} actions onView={(index)=>setDrawer(filteredOrders[index])} pageSize/>
        <div className="native-selection-footer"><span>{selectedOrders.length} selected across current preview</span><span>Quantity: <strong>{selectedQty}</strong></span><span>Sample amount: <strong>₹{selectedAmount.toLocaleString("en-IN")}</strong></span><div className="native-footer-actions"><button type="button" className="native-btn secondary" disabled={!selectedOrders.length} onClick={()=>setTab("Bulk Conversion")}>Preview Bulk Selection</button><button type="button" className="native-btn primary" disabled={!selectedOrders.length} onClick={()=>setDialog("billing")}>Review Invoice Preview</button></div></div>
      </>:<>
        {(() => {
          const bulkRows=selectedOrders.map((row)=>[row[0],row[4],row[7],row[8],row[10],"Demo: Not submitted","—"]);
          return <>
            <Summary items={[{label:"Selected",value:selectedOrders.length},{label:"Needs Review",value:selectedOrders.filter((row)=>row[10].includes("Review required")).length},{label:"Submitted",value:"0"}]}/>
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

function PurchaseOrder({ view }) {
  const [tab,setTab]=useState(view==="list"?"List":view==="approval"?"Details":"Entry");
  const { markDirty, resetDirty, requestCancel, dialog: exitDialog } = useFormExitGuard();
  const [selectedRecord,setSelectedRecord]=useState(null);
  const purchaseOrderRecords=[
    {id:"PO-10041",date:"18-Dec-2026",entryDate:"2026-12-18",supplier:"Apex Distributors",expectedDelivery:"22-Dec-2026",expectedDeliveryDate:"2026-12-22",ordered:"384",received:"0",pending:"384",amount:"₹5,684",approval:"Demo: Pending",fulfillment:"Demo: Open",company:"Tata Consumer",godown:"Main Godown",reference:"MARKET-YARD",lines:purchaseOrderLines},
    {id:"PO-10040",date:"16-Dec-2026",entryDate:"2026-12-16",supplier:"Om Agencies",expectedDelivery:"20-Dec-2026",expectedDeliveryDate:"2026-12-20",ordered:"240",received:"240",pending:"0",amount:"₹4,120",approval:"Demo: Approved",fulfillment:"Demo: Closed",company:"HUL",godown:"Market Yard",reference:"OM-240",lines:[["1","P003","Tata Salt","PCS","240","28.00","120","0","24.50","0%","18%","₹4,120"]]},
  ];
  const purchaseRows=useEditableRows(purchaseOrderRecords[0].lines);
  const filters=usePreviewFilters(previewFilterDefaults.purchaseOrder,["fromDate","toDate"]);
  const listRows=purchaseOrderRecords.map((record)=>[
    record.id,record.date,record.supplier,record.company,record.godown,record.reference,record.expectedDelivery,record.ordered,record.received,record.pending,record.amount,record.approval,record.fulfillment,
  ]);
  const filteredRows=listRows.filter((row)=>(
    isWithinPreviewDateRange(row[1],filters.applied.fromDate,filters.applied.toDate)
    && (filters.applied.supplier==="All"||row[2]===filters.applied.supplier)
    && (filters.applied.approval==="All"||row[11].replace(/^Demo:\s*/,"")===filters.applied.approval)
    && (filters.applied.fulfillment==="All"||row[12].replace(/^Demo:\s*/,"")===filters.applied.fulfillment)
    && row.join(" ").toLowerCase().includes(filters.applied.search.toLowerCase())
  ));
  const recordForForm=selectedRecord||purchaseOrderRecords[0];
  const openNew=()=>{
    setSelectedRecord(null);
    purchaseRows.resetRows(purchaseOrderRecords[0].lines);
    setTab("Entry");
  };
  const openEdit=(index)=>{
    const record=purchaseOrderRecords.find((item)=>item.id===filteredRows[index]?.[0]);
    if(!record)return;
    setSelectedRecord(record);
    purchaseRows.resetRows(record.lines);
    setTab("Entry");
  };
  const openDetails=(index)=>{
    const record=purchaseOrderRecords.find((item)=>item.id===filteredRows[index]?.[0]);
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
      {tab==="List"&&<PageHeader eyebrow="Manage supplier orders" title="Purchase Order List" actions={<button type="button" className="native-btn primary" onClick={openNew}><Plus size={14}/>New Purchase Order</button>}/>}
      {tab==="List"&&<Tabs tabs={["Entry","List"]} current={tab} onChange={(nextTab)=>nextTab==="Entry"?openNew():setTab(nextTab)}/>}
      {tab==="Entry"?<>
        <div className="purchase-billing-page purchase-invoice-compact native-feature-preview">
          <div className="purchase-billing-card">
            <header className="purchase-billing-header">
              <div className="purchase-billing-title-wrap"><h2>Purchase Order</h2><span className="purchase-billing-badge">Preview</span></div>
              <div className="purchase-billing-header-actions">
                <button type="button" className="purchase-header-btn purchase-header-save-invoice" disabled title="Saving is unavailable for sample records"><Save size={14}/>Save Draft unavailable</button>
                <button type="button" className="erp-form-cancel-button" onClick={cancelEntry}><X size={14}/>Cancel</button>
                <button type="button" className="purchase-header-icon-btn" title="Print unavailable" disabled><Printer size={14}/></button>
              </div>
            </header>
            <section className="purchase-billing-section purchase-header-section">
              <div className="purchase-section-heading"><div className="purchase-section-title"><span className="purchase-section-dot"/><h3>Purchase Order Header</h3></div><div className="purchase-header-meta"><span>Sample PO No: <strong>{recordForForm.id}</strong></span></div></div>
              <div className="purchase-header-grid">
                <div className="labeled-input"><label>PO Series</label><input className="erp-input" defaultValue="PO" readOnly/></div>
                <div className="labeled-input"><label>PO Number</label><input className="erp-input" defaultValue={recordForForm.id} readOnly/></div>
                <div className="labeled-input"><label>PO Date</label><input className="erp-input" type="date" defaultValue={recordForForm.entryDate}/></div>
                <div className="labeled-input"><label>Supplier *</label><select className="erp-select" defaultValue={recordForForm.supplier}><option>Apex Distributors</option><option>Om Agencies</option></select></div>
                <div className="labeled-input"><label>Company *</label><select className="erp-select" defaultValue={recordForForm.company}><option>Tata Consumer</option><option>Nestle</option><option>HUL</option></select></div>
                <div className="labeled-input"><label>Godown *</label><select className="erp-select" defaultValue={recordForForm.godown}><option>Main Godown</option><option>Market Yard</option></select></div>
                <div className="labeled-input"><label>Expected Delivery</label><input className="erp-input" type="date" defaultValue={recordForForm.expectedDeliveryDate}/></div>
                <div className="labeled-input"><label>Reference</label><input className="erp-input" defaultValue={recordForForm.reference}/></div>
                <div className="labeled-input" style={{gridColumn:"span 2"}}><label>Narration</label><input className="erp-input" placeholder="Narration"/></div>
              </div>
            </section>
            <section className="purchase-billing-section purchase-product-section">
              <div className="billing-section-heading billing-product-heading">
                <div className="billing-product-toolbar"><div className="billing-section-title"><span className="billing-section-dot"/><h3>Product Entry</h3></div><button type="button" className="billing-toolbar-button" onClick={purchaseRows.addRow}><Plus size={14}/>Add Row</button><button type="button" className="billing-toolbar-button" onClick={purchaseRows.clearRows}>Clear All</button></div>
              </div>
              <EditablePurchaseGrid columns={["Srl.","Product Code","Product Name","Unit","Pack","MRP","Order Qty","Free Qty","Purchase Rate","Discount","Tax","Amount"]} rows={purchaseRows.rows} onCellChange={purchaseRows.updateCell} onRemove={purchaseRows.removeRow}/>
            </section>
            <section className="purchase-billing-section purchase-summary-section">
              <div className="purchase-summary-heading"><div className="purchase-section-title"><span className="purchase-section-dot"/><h3>Purchase Order Summary</h3></div><span className="entry-summary-net">Net Amount: <strong>₹5,684.00</strong></span></div>
              <div className="summary-bar purchase-summary-grid"><div>Order Quantity: <span className="amount">384</span></div><div>Gross Amount: <span className="amount">₹5,684.00</span></div><div>Discount: <span className="amount">-₹0.00</span></div><div>GST Amount: <span className="amount">₹0.00</span></div></div>
            </section>
            <div className="purchase-footer-actions native-feature-footer"><span className="native-entry-preview-note">Illustrative totals are static; edits are local and are not recalculated or saved.</span><div><button type="button" className="erp-form-cancel-button" onClick={cancelEntry}>Cancel</button><button type="button" className="purchase-header-save-invoice" disabled title="Approval workflow is unavailable"><Save size={14}/>Submit unavailable</button></div></div>
          </div>
        </div>
      </>:tab==="List"?<>
        <PreviewNotice/>
        <FilterBar onApply={filters.apply} onClear={filters.clear} error={filters.error}>
          <Field label="From Date" value={filters.draft.fromDate} type="date" onChange={(value)=>filters.update("fromDate",value)}/>
          <Field label="To Date" value={filters.draft.toDate} type="date" onChange={(value)=>filters.update("toDate",value)}/>
          <Field label="Supplier" value={filters.draft.supplier} options={["All","Apex Distributors","Om Agencies"]} onChange={(value)=>filters.update("supplier",value)}/>
          <Field label="Approval" value={filters.draft.approval} options={["All","Pending","Approved"]} onChange={(value)=>filters.update("approval",value)}/>
          <Field label="Fulfillment" value={filters.draft.fulfillment} options={["All","Open","Closed"]} onChange={(value)=>filters.update("fulfillment",value)}/>
          <Field label="Search PO/supplier/reference" value={filters.draft.search} onChange={(value)=>filters.update("search",value)}/>
        </FilterBar>
        <NativeGrid title="Purchase Orders" columns={["PO Number","PO Date","Supplier","Company","Godown","Reference","Expected Delivery","Ordered Qty","Received Qty","Pending Qty","PO Amount","Approval","Fulfillment"]} rows={filteredRows} actions onView={openDetails} onEdit={openEdit} pageSize/>
      </>:<>
        <PageHeader eyebrow="Purchase Orders / List" title="Purchase Order Details" actions={<button type="button" className="native-btn secondary" onClick={returnToList}>Back to List</button>}/>
        <PreviewNotice>Read-only preview details. Edits and approvals are not saved.</PreviewNotice>
        <Summary items={[
          {label:"PO Number",value:recordForForm.id},
          {label:"Supplier",value:recordForForm.supplier},
          {label:"Company / Godown",value:`${recordForForm.company} / ${recordForForm.godown}`},
          {label:"Expected Delivery",value:recordForForm.expectedDelivery},
          {label:"PO Amount",value:recordForForm.amount},
          {label:"Status",value:recordForForm.approval.replace(/^Demo:\s*/,"")},
        ]}/>
        <NativeGrid title="Purchase Order Lines" columns={["Product Code","Product","Unit","Pack","MRP","Ordered Qty","Free Qty","Purchase Rate","Discount","Tax","Amount"]} rows={recordForForm.lines.map((line)=>[line[1],line[2],line[3],line[4],line[5],line[6],line[7],line[8],line[9],line[10],line[11]])} pageSize/>
      </>}
    </div>
  );
}

function GoodsReceiptNote({ view }) {
  const [tab,setTab]=useState(view==="list"?"List":view==="approval"?"Details":"Entry");
  const { markDirty, resetDirty, requestCancel, dialog: exitDialog } = useFormExitGuard();
  const [selectedRecord,setSelectedRecord]=useState(null);
  const receiptRows=useEditableRows(goodsReceiptLines);
  const filters=usePreviewFilters(previewFilterDefaults.goodsReceipt,["fromDate","toDate"]);
  const grnRecords=[
    {id:"GRN-00482",date:"18-Dec-2026",supplier:"Apex Distributors",po:"PO-10041",invoice:"APX-44521",challan:"DC-88214",company:"Tata Consumer",godown:"Main Godown",received:"384",accepted:"382",damaged:"2",rejected:"0",approval:"Demo: Pending",stock:"Demo: Not posted",matching:"Demo: Not matched",lines:goodsReceiptLines},
  ];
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
      {tab==="List"&&<PageHeader eyebrow="Track supplier receipts" title="Goods Receipt Note List" actions={<button type="button" className="native-btn primary" onClick={openNew}><Plus size={14}/>New Goods Receipt</button>}/>}
      {(tab==="List"||tab==="Purchase Matching")&&<Tabs tabs={["Entry","List","Purchase Matching"]} current={tab} onChange={(nextTab)=>nextTab==="Entry"?setTab("Entry"):setTab(nextTab)}/>}
      {tab==="Entry"?<>
        <div className="purchase-billing-page purchase-invoice-compact native-feature-preview">
          <div className="purchase-billing-card">
            <header className="purchase-billing-header">
              <div className="purchase-billing-title-wrap"><h2>Goods Receipt Note</h2><span className="purchase-billing-badge">Preview</span></div>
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
              <EditablePurchaseGrid columns={["Srl.","Product","Unit","Batch","MRP","Expiry","Ordered","Previously","Pending","Received","Accepted","Damaged","Rejected","Provisional Rate","Amount"]} rows={receiptRows.rows} onCellChange={receiptRows.updateCell} onRemove={receiptRows.removeRow}/>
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
        <FilterBar onApply={filters.apply} onClear={filters.clear} error={filters.error}>
          <Field label="From Date" value={filters.draft.fromDate} type="date" onChange={(value)=>filters.update("fromDate",value)}/>
          <Field label="To Date" value={filters.draft.toDate} type="date" onChange={(value)=>filters.update("toDate",value)}/>
          <Field label="Supplier" value={filters.draft.supplier} options={["All","Apex Distributors","Om Agencies"]} onChange={(value)=>filters.update("supplier",value)}/>
          <Field label="Approval" value={filters.draft.approval} options={["All","Pending"]} onChange={(value)=>filters.update("approval",value)}/>
          <Field label="Invoice Match" value={filters.draft.match} options={["All","Not matched"]} onChange={(value)=>filters.update("match",value)}/>
          <Field label="Search GRN/PO/supplier" value={filters.draft.search} onChange={(value)=>filters.update("search",value)}/>
        </FilterBar>
        <NativeGrid title="Goods Receipt Notes" columns={["GRN Number","Receipt Date","Supplier","PO Reference","Company / Godown","Received Qty","Accepted Qty","Damaged / Rejected","Approval","Stock Post","Invoice Match"]} rows={filteredRows} actions onView={openDetails} onEdit={openEdit} pageSize/>
      </>:tab==="Details"?<>
        <PageHeader eyebrow="Goods Receipt Notes / List" title="Goods Receipt Details" actions={<button type="button" className="native-btn secondary" onClick={returnToList}>Back to List</button>}/>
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
        <NativeGrid title="Receipt Lines" columns={["Product","Batch","PO Qty","Received Qty","Accepted Qty","Damaged Qty","Rejected Qty","Rate","Amount"]} rows={recordForReview.lines.map((line)=>[line[1],line[3],line[6],line[9],line[10],line[11],line[12],line[13],line[14]])} pageSize/>
      </>:<>
        <PageHeader eyebrow="Vouchers" title="GRN Purchase Matching — Preview"/>
        <PreviewNotice>Illustrative comparison only. PO, GRN and Purchase invoice records are not linked here.</PreviewNotice>
        <Summary items={[{label:"PO Quantity",value:"384 · sample"},{label:"GRN Accepted",value:"382 · sample"},{label:"Invoiced",value:"Not linked"},{label:"Pending Basis",value:"Not defined"}]}/>
        <NativeGrid title="Three-Way Comparison — Illustrative" columns={["Product","PO Qty","GRN Accepted","Invoiced","Invoice Qty","Pending","PO Rate","Supplier Rate","Difference","Status"]} rows={[["Parle-G Gold","240","238","0","238","2","12.75","12.80","+0.05","Demo: Review"],["Lay's Classic","144","144","0","144","0","18.20","18.20","0.00","Demo: Not matched"]]} pageSize/>
      </>}
    </div>
  );
}

function ReorderPlanning({ view }) {
  const [currentView,setCurrentView]=useState(view);
  const [drawer,setDrawer]=useState(null);
  const [selected,setSelected]=useState([]);
  const filters=usePreviewFilters(previewFilterDefaults.reorder);
  const products=[
    {row:["P001","Parle-G Gold","PCS","180","96","240","60","120","7","240","12.75","₹3,060","Demo: High"],company:"Tata Consumer",godown:"Main Godown",supplier:"Apex Distributors",history:[["This Month","96","Illustrative"],["Last Month","101","Illustrative"],["Previous Month","89","Illustrative"]]},
    {row:["P002","Lay's Classic","PCS","42","52","120","30","72","5","180","18.20","₹3,276","Demo: Critical"],company:"Nestle",godown:"Market Yard",supplier:"Apex Distributors",history:[["This Month","52","Illustrative"],["Last Month","48","Illustrative"],["Previous Month","57","Illustrative"]]},
    {row:["P003","Tata Salt","PCS","320","75","200","40","0","10","120","24.50","₹2,940","Demo: Normal"],company:"HUL",godown:"Main Godown",supplier:"Om Agencies",history:[["This Month","75","Illustrative"],["Last Month","68","Illustrative"],["Previous Month","81","Illustrative"]]},
  ];
  const filteredProducts=products.filter((product)=>(
    (filters.applied.company==="All"||product.company===filters.applied.company)
    && (filters.applied.godown==="All"||product.godown===filters.applied.godown)
    && (filters.applied.supplier==="All"||product.supplier===filters.applied.supplier)
    && (filters.applied.priority==="All"||product.row[12].replace(/^Demo:\s*/,"")===filters.applied.priority)
    && product.row.join(" ").toLowerCase().includes(filters.applied.search.toLowerCase())
  ));
  const filteredRows=filteredProducts.map((product)=>product.row);
  const selectedProducts=products.filter((product)=>selected.includes(product.row[0]));
  const toggleAll=(visibleKeys)=>setSelected((current)=>{
    const allSelected=visibleKeys.every((key)=>current.includes(key));
    return allSelected?current.filter((key)=>!visibleKeys.includes(key)):[...new Set([...current,...visibleKeys])];
  });
  if(currentView==="entry") return <FeatureEntryForm title="Reorder Planning" onCancel={()=>setCurrentView("list")} fields={[
    {label:"Request Date",value:"2026-12-18",type:"date"},
    {label:"Supplier",value:"Apex Distributors",options:["Apex Distributors","Om Agencies"]},
    {label:"Company",value:"Tata Consumer",options:["Tata Consumer","Nestle","HUL"]},
    {label:"Godown",value:"Main Godown",options:["Main Godown","Market Yard"]},
    {label:"Expected Delivery",value:"2026-12-22",type:"date"},
    {label:"Reference",value:"REORDER-DEC-18"},
  ]} columns={["Product Code","Product Name","Current Stock","Minimum Stock","Pending PO","Suggested Qty","Purchase Rate","Estimated Amount"]} rows={[
    ["P001","Parle-G Gold","180","120","60","240","12.75","₹3,060"],
    ["P002","Lay's Classic","42","72","30","180","18.20","₹3,276"],
  ]}/>;
  return (
    <div className="native-preview-page erp-transaction-list-page sales-invoice-modern">
      <PageHeader eyebrow="Stock Management" title="Reorder Planning" actions={<><button type="button" className="native-btn secondary" disabled title="Export is unavailable for sample rows"><Printer size={14}/>Export unavailable</button><button type="button" className="native-btn secondary" onClick={()=>setCurrentView("entry")}>New Planning Preview</button><button type="button" className="native-btn primary" disabled={!filteredProducts.length} onClick={()=>setDrawer(selectedProducts[0]||filteredProducts[0]||null)}>Review Suggestions</button></>}/>
      <PreviewNotice>All quantities and rates are illustrative. Demand window, stock scope and reorder formula are not defined.</PreviewNotice>
      <FilterBar onApply={filters.apply} onClear={filters.clear}>
        <Field label="Company" value={filters.draft.company} options={["All","Tata Consumer","Nestle","HUL"]} onChange={(value)=>filters.update("company",value)}/>
        <Field label="Godown" value={filters.draft.godown} options={["All","Main Godown","Market Yard"]} onChange={(value)=>filters.update("godown",value)}/>
        <Field label="Supplier" value={filters.draft.supplier} options={["All","Apex Distributors","Om Agencies"]} onChange={(value)=>filters.update("supplier",value)}/>
        <Field label="Priority" value={filters.draft.priority} options={["All","Critical","High","Normal"]} onChange={(value)=>filters.update("priority",value)}/>
        <Field label="Search product" value={filters.draft.search} onChange={(value)=>filters.update("search",value)}/>
      </FilterBar>
      <Summary items={[{label:"Illustrative Products",value:filteredRows.length},{label:"Selected",value:selectedProducts.length},{label:"Reorder Formula",value:"Not defined"}]}/>
      <NativeGrid title="Purchase Reorder Suggestions — Illustrative" columns={["Product","Product Name","Unit","Current","Average Sales","Minimum","Safety","Pending PO","Lead Days","Suggested","Last Purchase Rate","Estimated Amount","Priority"]} rows={filteredRows} selectable selected={selected} getRowKey={(row)=>row[0]} onToggleRow={(productId)=>setSelected((items)=>items.includes(productId)?items.filter((item)=>item!==productId):[...items,productId])} onToggleAll={toggleAll} actions onView={(index)=>setDrawer(filteredProducts[index]||null)} pageSize/>
      {drawer&&<Drawer title={`Product Analysis — ${drawer.row[0]} ${drawer.row[1]}`} onClose={()=>setDrawer(null)}>
        <Summary items={[{label:"Current Stock · sample",value:drawer.row[3]},{label:"Average Sales · sample",value:drawer.row[4]},{label:"Suggested Qty · not calculated",value:drawer.row[9]}]}/>
        <PreviewNotice>Product history and suggestion figures are synthetic; this is not a buying recommendation.</PreviewNotice>
        <NativeGrid title="Illustrative Sales History" columns={["Period","Qty","Demand"]} rows={drawer.history}/>
      </Drawer>}
    </div>
  );
}

function CollectionReconciliation({ view }) {
  const [currentView,setCurrentView]=useState(view);
  const [dialog,setDialog]=useState(false);
  const [selectedRecord,setSelectedRecord]=useState(null);
  const filters=usePreviewFilters(previewFilterDefaults.collection);
  const records=[
    {load:"LD-4421",loadDate:"18-Dec-2026",salesman:"Rahul Patil",collectionDate:"18-Dec-2026",company:"Tata Consumer",type:"Tender",method:"Cash",recorded:"₹34,200",actual:"₹32,950",difference:"-₹1,250",review:"Demo: Unverified",remarks:"Recount cash"},
    {load:"LD-4421",loadDate:"18-Dec-2026",salesman:"Rahul Patil",collectionDate:"18-Dec-2026",company:"Tata Consumer",type:"Tender",method:"UPI",recorded:"₹28,740",actual:"₹29,000",difference:"+₹260",review:"Demo: Verified",remarks:"Four merchant batches"},
    {load:"LD-4421",loadDate:"18-Dec-2026",salesman:"Rahul Patil",collectionDate:"18-Dec-2026",company:"Tata Consumer",type:"Tender",method:"Cheque",recorded:"₹21,680",actual:"₹20,990",difference:"-₹690",review:"Demo: Pending",remarks:"Cheques 3 / 3"},
    {load:"LD-4421",loadDate:"18-Dec-2026",salesman:"Rahul Patil",collectionDate:"18-Dec-2026",company:"Tata Consumer",type:"Transaction source",method:"Credit",recorded:"₹12,400",actual:"—",difference:"Not applicable",review:"Demo: Source only",remarks:"Not a tender"},
    {load:"LD-4421",loadDate:"18-Dec-2026",salesman:"Rahul Patil",collectionDate:"18-Dec-2026",company:"Tata Consumer",type:"Transaction source",method:"Returns",recorded:"₹2,100",actual:"—",difference:"Not applicable",review:"Demo: Source only",remarks:"Not a tender"},
    {load:"LD-4421",loadDate:"18-Dec-2026",salesman:"Rahul Patil",collectionDate:"18-Dec-2026",company:"Tata Consumer",type:"Transaction source",method:"Cancelled Invoices",recorded:"₹1,500",actual:"—",difference:"Not applicable",review:"Demo: Source only",remarks:"Not a tender"},
    {load:"LD-4419",loadDate:"17-Dec-2026",salesman:"Neha Singh",collectionDate:"17-Dec-2026",company:"Nestle",type:"Tender",method:"UPI",recorded:"₹18,600",actual:"₹18,600",difference:"₹0",review:"Demo: Verified",remarks:"Illustrative second load"},
  ];
  const visibleRecords=records.filter((record)=>(
    (filters.applied.loadNumber==="All"||record.load===filters.applied.loadNumber)
    && isSamePreviewDate(record.loadDate,filters.applied.loadDate)
    && (filters.applied.salesman==="All"||record.salesman===filters.applied.salesman)
    && isSamePreviewDate(record.collectionDate,filters.applied.collectionDate)
    && (filters.applied.company==="All"||record.company===filters.applied.company)
    && `${record.load} ${record.salesman} ${record.company} ${record.type} ${record.method} ${record.remarks}`.toLowerCase().includes(filters.applied.search.toLowerCase())
  ));
  const tableRows=visibleRecords.map((record)=>[record.type,record.method,record.recorded,record.actual,record.difference,record.review,record.remarks]);
  if(currentView==="entry") return <FeatureEntryForm title="Collection Reconciliation" onCancel={()=>setCurrentView("list")} fields={[
    {label:"Load Number",value:"LD-4421",options:["LD-4421","LD-4419"]},
    {label:"Load Date",value:"2026-12-18",type:"date"},
    {label:"Salesman",value:"Rahul Patil",options:["Rahul Patil","Neha Singh"]},
    {label:"Collection Date",value:"2026-12-18",type:"date"},
    {label:"Company",value:"Tata Consumer",options:["Tata Consumer","Nestle","HUL"]},
  ]} columns={["Payment Mode","Recorded Collection","Actual Handover","Difference","Verification","Remarks"]} rows={[
    ["Cash","₹34,200","₹32,950","-₹1,250","Unverified","Recount cash"],
    ["UPI","₹28,740","₹29,000","+₹260","Verified","Four merchant batches"],
  ]}/>;
  return (
    <div className="native-preview-page erp-transaction-list-page sales-invoice-modern">
      <PageHeader eyebrow="Transactions" title="Collection Reconciliation" actions={<><button type="button" className="native-btn secondary" disabled title="Printing is unavailable for sample records"><Printer size={14}/>Print unavailable</button><button type="button" className="native-btn primary" onClick={()=>setDialog(true)}>Review Difference Preview</button></>}/>
      <PreviewNotice>Tender amounts and transaction-source amounts are separate. Reconciliation totals are not shown because their scope is unapproved.</PreviewNotice>
      <FilterBar onApply={filters.apply} onClear={filters.clear}>
        <Field label="Load Number" value={filters.draft.loadNumber} options={["All","LD-4421","LD-4419"]} onChange={(value)=>filters.update("loadNumber",value)}/>
        <Field label="Load Date" value={filters.draft.loadDate} type="date" onChange={(value)=>filters.update("loadDate",value)}/>
        <Field label="Salesman" value={filters.draft.salesman} options={["All","Rahul Patil","Neha Singh"]} onChange={(value)=>filters.update("salesman",value)}/>
        <Field label="Collection Date" value={filters.draft.collectionDate} type="date" onChange={(value)=>filters.update("collectionDate",value)}/>
        <Field label="Company" value={filters.draft.company} options={["All","Tata Consumer","Nestle"]} onChange={(value)=>filters.update("company",value)}/>
        <Field label="Search load/source" value={filters.draft.search} onChange={(value)=>filters.update("search",value)}/>
      </FilterBar>
      <Summary items={[{label:"Tender Lines · sample",value:visibleRecords.filter((record)=>record.type==="Tender").length},{label:"Source Categories · sample",value:visibleRecords.filter((record)=>record.type!=="Tender").length},{label:"Difference Total",value:"Not calculated"}]}/>
      <NativeGrid title="Collection Comparison" columns={["Record Type","Tender / Source","Recorded Amount","Actual Handover","Difference","Review","Remarks"]} rows={tableRows} actions onView={(index)=>setSelectedRecord(visibleRecords[index]||null)} pageSize/>
      {selectedRecord&&<Drawer title={`Collection Details — ${selectedRecord.load}`} onClose={()=>setSelectedRecord(null)}>
        <Summary items={[
          {label:"Load / Salesman",value:`${selectedRecord.load} / ${selectedRecord.salesman}`},
          {label:"Collection Date",value:selectedRecord.collectionDate},
          {label:"Record Type",value:selectedRecord.type},
          {label:"Payment Mode",value:selectedRecord.method},
          {label:"Recorded Amount",value:selectedRecord.recorded},
          {label:"Actual Handover",value:selectedRecord.actual},
          {label:"Difference",value:selectedRecord.difference},
          {label:"Review",value:selectedRecord.review.replace(/^Demo:\s*/,"")},
        ]}/>
        <PreviewNotice>Sample details only. No receipt, settlement, or accounting record is changed.</PreviewNotice>
      </Drawer>}
      {dialog&&<Dialog title="Difference Review — Preview Only" onClose={()=>setDialog(false)}>
        <FilterBar><Field label="Reason" value="Cash recount" options={["Cash recount","Cheque not handed","UPI difference"]}/><Field label="Remarks" value="Recounted by operator"/><Field label="Supporting Reference" value="Handover slip 4421"/></FilterBar>
        <div className="native-info">This dialog is local only. It does not update receipts, Settle Load balances, outstanding, or accounting.</div>
      </Dialog>}
    </div>
  );
}

function PhysicalStockReconciliation({ view }) {
  const [currentView,setCurrentView]=useState(view);
  const [tab,setTab]=useState("Stock Count");
  const [drawer,setDrawer]=useState(null);
  const filters=usePreviewFilters(previewFilterDefaults.physicalCount,["countDate","countDate"]);
  const countRows=[
    ["P001","Parle-G Gold","B2401","15.00","PCS","180","176","-4","Demo: Shortage","Damage checked"],
    ["P002","Lay's Classic","B2408","20.00","PCS","96","96","0","Demo: Counted",""],
    ["P003","Tata Salt","B2399","28.00","PCS","120","0","-120","Demo: Explicit Zero","Shelf count"],
    ["P004","Himalaya Soap","B2211","55.00","PCS","0","","—","Demo: Not Counted",""],
  ];
  const countMetadata={
    P001:{count:"CNT-00812",date:"2026-12-18",company:"Tata Consumer",godown:"Main Godown",countedBy:"Warehouse Staff"},
    P002:{count:"CNT-00812",date:"2026-12-18",company:"Tata Consumer",godown:"Main Godown",countedBy:"Warehouse Staff"},
    P003:{count:"CNT-00812",date:"2026-12-18",company:"Nestle",godown:"Market Yard",countedBy:"Warehouse Staff"},
    P004:{count:"CNT-00812",date:"2026-12-18",company:"Nestle",godown:"Main Godown",countedBy:"Warehouse Staff"},
  };
  const filteredCountRows=countRows.filter((row)=>{
    const metadata=countMetadata[row[0]];
    return (!filters.applied.countNumber||metadata.count.toLowerCase().includes(filters.applied.countNumber.toLowerCase()))
      && isWithinPreviewDateRange(metadata.date,filters.applied.countDate,filters.applied.countDate)
      && (filters.applied.company==="All"||metadata.company===filters.applied.company)
      && (filters.applied.godown==="All"||metadata.godown===filters.applied.godown)
      && (filters.applied.countedBy==="All"||metadata.countedBy===filters.applied.countedBy)
      && (filters.applied.status==="All"||row[8].replace(/^Demo:\s*/,"")===filters.applied.status)
      && row.join(" ").toLowerCase().includes(filters.applied.search.toLowerCase());
  });
  if(currentView==="entry") return <FeatureEntryForm title="Physical Stock Reconciliation" onCancel={()=>setCurrentView("list")} fields={[
    {label:"Count Number",value:"CNT-00813"},
    {label:"Count Date",value:"2026-12-18",type:"date"},
    {label:"Company",value:"Tata Consumer",options:["Tata Consumer","Nestle","HUL"]},
    {label:"Godown",value:"Main Godown",options:["Main Godown","Market Yard"]},
    {label:"Counted By",value:"Warehouse Staff",options:["Warehouse Staff"]},
    {label:"Status",value:"Draft",options:["Draft","In Progress","Review"]},
  ]} columns={["Product Code","Product Name","Batch","ERP Qty","Physical Qty","Difference","Count Status","Remarks"]} rows={[
    ["P001","Parle-G Gold","B2401","180","176","-4","Counted","Damage checked"],
    ["P002","Lay's Classic","B2408","96","96","0","Counted",""],
  ]}/>;
  return (
    <div className="native-preview-page erp-transaction-list-page sales-invoice-modern">
      <PageHeader eyebrow="Stock Management" title="Physical Stock Reconciliation" actions={<><button type="button" className="native-btn secondary" onClick={()=>setCurrentView("entry")}><Plus size={14}/>New Count Preview</button><button type="button" className="native-btn primary" onClick={()=>setTab("Discrepancy Review")}>Review Differences</button></>}/>
      <PreviewNotice>Count values are illustrative. Blank means not counted; explicit zero is a counted value. No stock is adjusted.</PreviewNotice>
      <Tabs tabs={["Stock Count","Discrepancy Review","Stock Adjustment Approval"]} current={tab} onChange={setTab}/>
      {tab==="Stock Count"?<>
        <FilterBar onApply={filters.apply} onClear={filters.clear} error={filters.error}>
          <Field label="Count Number" value={filters.draft.countNumber} onChange={(value)=>filters.update("countNumber",value)}/>
          <Field label="Count Date" value={filters.draft.countDate} type="date" onChange={(value)=>filters.update("countDate",value)}/>
          <Field label="Company" value={filters.draft.company} options={["All","Tata Consumer","Nestle"]} onChange={(value)=>filters.update("company",value)}/>
          <Field label="Godown" value={filters.draft.godown} options={["All","Main Godown","Market Yard"]} onChange={(value)=>filters.update("godown",value)}/>
          <Field label="Counted By" value={filters.draft.countedBy} options={["All","Warehouse Staff"]} onChange={(value)=>filters.update("countedBy",value)}/>
          <Field label="Status" value={filters.draft.status} options={["All","Shortage","Counted","Explicit Zero","Not Counted"]} onChange={(value)=>filters.update("status",value)}/>
          <Field label="Search product/batch" value={filters.draft.search} onChange={(value)=>filters.update("search",value)}/>
        </FilterBar>
        <Summary items={[{label:"Illustrative Lines",value:filteredCountRows.length},{label:"Not Counted",value:filteredCountRows.filter((row)=>row[8].includes("Not Counted")).length},{label:"Explicit Zero",value:filteredCountRows.filter((row)=>row[8].includes("Explicit Zero")).length},{label:"Discrepancy Review",value:"Preview only"}]}/>
        <NativeGrid title="Stock Count Grid — Illustrative" columns={["Product Code","Product Name","Batch","MRP","Unit","ERP Qty","Physical Qty","Difference","Count Status","Remarks"]} rows={filteredCountRows} actions onView={(index)=>setDrawer(filteredCountRows[index]||null)} pageSize/>
        {drawer&&<Drawer title={`Count Line — ${drawer[0]} ${drawer[1]}`} onClose={()=>setDrawer(null)}>
          <Summary items={[{label:"ERP Qty · sample",value:drawer[5]},{label:"Physical Qty",value:drawer[6]===""?"Not counted":drawer[6]},{label:"Difference · sample",value:drawer[7]},{label:"Count Status",value:drawer[8]}]}/>
          <PreviewNotice>Difference and snapshot values are sample data; movements are not reconciled.</PreviewNotice>
        </Drawer>}
      </>:tab==="Discrepancy Review"?<>
        <NativeGrid title="Discrepancy Review — Illustrative" columns={["Product","ERP Snapshot","Physical","Intervening Movement","Reconciled Qty","Difference","Reason","Review"]} rows={[
          ["Parle-G Gold","180","176","-2 Sales","178","-2","Damage / breakage","Demo: Pending"],
          ["Tata Salt","120","0","0","120","-120","Shelf missing","Demo: Review"],
        ]} pageSize/>
      </>:<>
        <NativeGrid title="Proposed Stock Adjustments — Preview" columns={["Request","Count","Product","ERP Qty","Physical Qty","Adjustment","Status"]} rows={[
          ["Sample ADJ-221","CNT-00812","Parle-G Gold","180","176","-4","Demo: Pending"],
          ["Sample ADJ-222","CNT-00812","Tata Salt","120","0","-120","Demo: Pending"],
        ]} pageSize/>
        <div className="native-entry-footer"><span>Adjustment posting is unavailable; sample quantities are not changed.</span><div><button type="button" className="native-btn secondary" disabled>Reject unavailable</button><button type="button" className="native-btn primary" disabled>Approve unavailable</button></div></div>
      </>}
    </div>
  );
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
        <FilterBar onApply={filters.apply} onClear={filters.clear} error={filters.error}>
          <Field label="From Date" value={filters.draft.fromDate} type="date" onChange={(value)=>filters.update("fromDate",value)}/>
          <Field label="To Date" value={filters.draft.toDate} type="date" onChange={(value)=>filters.update("toDate",value)}/>
          <Field label="Company" value={filters.draft.company} options={["All","Tata Consumer","Nestle","HUL"]} onChange={(value)=>filters.update("company",value)}/>
          <Field label="Godown" value={filters.draft.godown} options={["All","Main Godown","Market Yard"]} onChange={(value)=>filters.update("godown",value)}/>
          <Field label="Product" value={filters.draft.product} onChange={(value)=>filters.update("product",value)}/>
          <Field label="Category" value={filters.draft.category} options={["All","Biscuits","Snacks","Personal Care"]} onChange={(value)=>filters.update("category",value)}/>
          <Field label="Search report rows" value={filters.draft.search} onChange={(value)=>filters.update("search",value)}/>
        </FilterBar>
        <Summary items={[{label:"Report Data",value:"Illustrative"},{label:"Cost Basis",value:"Not defined"},{label:"Rows Shown",value:visibleProductReports.length}]}/>
        <NativeGrid title="Product Profitability — Illustrative" columns={["Product","Product Name","Sales Qty","Free Qty","Gross Sales","Discount","Returns","Net Sales","Illustrative Cost","Illustrative Gross Profit","Illustrative Margin","Cost Availability"]} rows={visibleProductReports.map((record)=>record.row)} pageSize/>
      </>:<>
        <FilterBar onApply={filters.apply} onClear={filters.clear} error={filters.error}>
          <Field label="From Date" value={filters.draft.fromDate} type="date" onChange={(value)=>filters.update("fromDate",value)}/>
          <Field label="To Date" value={filters.draft.toDate} type="date" onChange={(value)=>filters.update("toDate",value)}/>
          <Field label="Company" value={filters.draft.company} options={["All","Tata Consumer","Nestle","HUL"]} onChange={(value)=>filters.update("company",value)}/>
          <Field label="Customer" value={filters.draft.customer} onChange={(value)=>filters.update("customer",value)}/>
          <Field label="Area" value={filters.draft.area} options={["All","Pune","Nagpur"]} onChange={(value)=>filters.update("area",value)}/>
          <Field label="Salesman" value={filters.draft.salesman} options={["All","Rahul Patil","Neha Singh"]} onChange={(value)=>filters.update("salesman",value)}/>
          <Field label="Search report rows" value={filters.draft.search} onChange={(value)=>filters.update("search",value)}/>
        </FilterBar>
        <Summary items={[{label:"Report Data",value:"Illustrative"},{label:"Cost Basis",value:"Not defined"},{label:"Rows Shown",value:visibleCustomerReports.length}]}/>
        <NativeGrid title="Customer Profitability — Illustrative" columns={["Customer","Name","Area","Salesman","Invoices","Gross Sales","Discount","Returns","Net Sales","Illustrative Cost","Illustrative Gross Profit","Illustrative Margin","Cost Availability"]} rows={visibleCustomerReports.map((record)=>record.row)} pageSize/>
      </>}
    </div>
  );
}

export default function FeaturePreview({ feature, view = "entry" }) {
  if (feature === "Mobile Order Billing") return <MobileOrderBilling key={`${feature}-${view}`} view={view} />;
  if (feature === "Purchase Order") return <PurchaseOrder key={`${feature}-${view}`} view={view} />;
  if (feature === "Goods Receipt Note") return <GoodsReceiptNote key={`${feature}-${view}`} view={view} />;
  if (feature === "Reorder Planning") return <ReorderPlanning key={`${feature}-${view}`} view={view} />;
  if (feature === "Collection Reconciliation") return <CollectionReconciliation key={`${feature}-${view}`} view={view} />;
  if (feature === "Physical Stock Reconciliation") return <PhysicalStockReconciliation key={`${feature}-${view}`} view={view} />;
  if (feature === "Product Profitability" || feature === "Customer Profitability") return <ProfitabilityReports key={`${feature}-${view}`} feature={feature}/>;
  return null;
}
