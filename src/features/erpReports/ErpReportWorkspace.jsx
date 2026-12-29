import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { AlertTriangle, ArrowLeft, BarChart3, ChevronDown, ChevronLeft, ChevronRight, ChevronUp, Columns3, FileSpreadsheet, FileText, FoldVertical, Info, Maximize2, Minimize2, PanelLeft, Printer, RefreshCw, RotateCcw, Search, Settings2, SlidersHorizontal, UnfoldVertical, X } from "lucide-react";
import { ERP_ALL, ERP_CHOICES, ERP_DATES, ERP_LABELS, ERP_LISTS, defaultErpFilters, erpFilterProblem } from "../../../shared/erpReportDefinitions.js";
import ChartOfAccountsSetup from "../../ChartOfAccountsSetup";
import { businessDateIST } from "../../utils/businessDate";
import { bridgeLines, showCell, showNumber } from "../salesReports/format.js";
import PickList from "../salesReports/PickList.jsx";
import ReportGrid from "../salesReports/ReportGrid.jsx";
import { maySave, purposeOf, saveTitle } from "../salesReports/saveRights.js";
import "../salesReports/salesReports.css";
import { loadForExcel, loadGstr1Sections, loadLookups, loadReport } from "./api.js";
import { describeErpFilters, filePeriod } from "./describe.js";

const FIRST_VIEW = { search: "", sortKey: "", sortDirection: 1, page: 1, pageSize: 50, group: "report", collapseAll: false, toggled: [], focusGroup: "" };
// The report list is one and the same list in every category; columns belong to a report.
const PLACE = (key) => (key === "list" ? "salesReports" : "erpReports");
const remember = (key, value) => { try { localStorage.setItem(`${PLACE(key)}.${key}`, JSON.stringify(value)); } catch { /* A full or blocked store only loses the preference. */ } };
const recall = (key, otherwise) => { try { return JSON.parse(localStorage.getItem(`${PLACE(key)}.${key}`)) ?? otherwise; } catch { return otherwise; } };
const CHART = ["trial-balance", "profit-loss", "balance-sheet", "cash-book", "bank-book"];
const WIDE = ["partyCodes", "productCodes", "supplierCodes", "accountCodes", "accountCode", "productCode"];
const same = (left, right) => JSON.stringify(left) === JSON.stringify(right);

/** Closes a small menu on an outside press or Escape. */
const useMenu = () => {
  const [open, setOpen] = useState(false); const box = useRef(null);
  useEffect(() => {
    if (!open) return undefined;
    const outside = (event) => { if (!box.current?.contains(event.target)) setOpen(false); };
    const key = (event) => { if (event.key === "Escape") setOpen(false); };
    document.addEventListener("mousedown", outside); document.addEventListener("keydown", key);
    return () => { document.removeEventListener("mousedown", outside); document.removeEventListener("keydown", key); };
  }, [open]);
  return [open, setOpen, box];
};

export default function ErpReportWorkspace({ report, onBack, reportMenu = {}, onSelectReport }) {
  const today = businessDateIST();
  const [filters, setFilters] = useState(() => defaultErpFilters(report, today));
  const [applied, setApplied] = useState(null);
  const [data, setData] = useState(null);
  const [view, setView] = useState(FIRST_VIEW);
  const [filtersOpen, setFiltersOpen] = useState(true);
  const [busy, setBusy] = useState("");
  const [error, setError] = useState(null);
  const [notice, setNotice] = useState("");
  const [lookups, setLookups] = useState({}); const [lookupState, setLookupState] = useState("loading"); const [lookupError, setLookupError] = useState(""); const [lookupTry, setLookupTry] = useState(0);
  const [searchText, setSearchText] = useState("");
  const [hiddenColumns, setHiddenColumns] = useState(() => recall(`columns.${report.slug}`, {}));
  const [widths, setWidths] = useState(() => recall(`widths.${report.slug}`, {}));
  const [maximized, setMaximized] = useState(false);
  const [listOpen, setListOpen] = useState(() => recall("list", true));
  const [openCategory, setOpenCategory] = useState(report.category);
  const [chartOpen, setChartOpen] = useState(false);
  const [columnsOpen, setColumnsOpen, columnsBox] = useMenu(); const [bridgeOpen, setBridgeOpen, bridgeBox] = useMenu(); const [sectionsOpen, setSectionsOpen, sectionsBox] = useMenu();
  const request = useRef(null);
  const nameOfLookup = useRef({});

  // Lists come from the server for this report alone, so no other screen has to be opened first.
  useEffect(() => {
    const controller = new AbortController();
    setLookupState("loading"); setLookupError("");
    loadLookups(report, filters.companyCode, controller.signal).then((next) => {
      if (controller.signal.aborted) return;
      for (const [name, list] of Object.entries(next)) nameOfLookup.current[name] = { ...nameOfLookup.current[name], ...Object.fromEntries(list.map((entry) => [entry.code, entry.name])) };
      setLookups(next); setLookupState("ready");
      // Only choices the new company does not have are dropped.
      setFilters((before) => {
        const after = { ...before }; const dropped = [];
        for (const [name, list] of Object.entries(next)) {
          if (name === "companyCode" || !before[name]?.length) continue;
          const known = new Set(list.map((entry) => entry.code));
          if (!Array.isArray(before[name])) { if (!known.has(before[name])) { after[name] = ""; dropped.push(ERP_LABELS[name]); } continue; }
          const kept = before[name].filter((code) => known.has(code));
          if (kept.length < before[name].length) { after[name] = kept; dropped.push(ERP_LABELS[name]); }
        }
        if (!dropped.length) return before;
        setNotice(`${dropped.join(", ")}: choices that do not belong to the selected company were removed.`);
        return after;
      });
    }).catch((failure) => { if (failure.name !== "AbortError") { setLookupState("failed"); setLookupError(failure.message); } });
    return () => controller.abort();
  }, [report, filters.companyCode, lookupTry]);

  useEffect(() => () => request.current?.abort(), []);

  const load = useCallback(async ({ kind, nextFilters, nextView, previous }) => {
    request.current?.abort();
    const controller = Object.assign(new AbortController(), { kind }); request.current = controller;
    setBusy(kind); setError(null);
    try {
      const answer = await loadReport(report, nextFilters, nextView, previous, controller.signal);
      if (controller.signal.aborted) return;
      setData({ ...answer, focusGroup: nextView.focusGroup }); setApplied(nextFilters); setView({ ...nextView, page: answer.page, focusGroup: "" });
      if (kind === "generate") { setFiltersOpen(false); setNotice(""); }
    } catch (failure) {
      if (failure.name === "AbortError" || controller.signal.aborted) return;
      setError({ message: failure.message, retry: { kind, nextFilters, nextView, previous } });
    } finally { if (request.current === controller) { request.current = null; setBusy(""); } }
  }, [report]);

  const allowedParties = useMemo(() => {
    const areas = new Set(filters.areaCodes || []);
    return areas.size ? (lookups.partyCodes || []).filter((party) => !party.areas?.length || party.areas.some((area) => areas.has(area))) : lookups.partyCodes || [];
  }, [lookups.partyCodes, filters.areaCodes]);

  const change = (name, value) => {
    setNotice("");
    const next = { ...filters, [name]: value };
    if (name === "areaCodes" && value.length && filters.partyCodes?.length) {
      const inArea = new Set((lookups.partyCodes || []).filter((party) => !party.areas?.length || party.areas.some((area) => value.includes(area))).map((party) => party.code));
      next.partyCodes = filters.partyCodes.filter((code) => inArea.has(code));
      if (next.partyCodes.length < filters.partyCodes.length) setNotice("Parties outside the selected areas were removed from Selected Parties.");
    }
    setFilters(next);
  };
  const problem = erpFilterProblem(report, filters);
  const generate = (event) => {
    event?.preventDefault();
    // Read from the request itself: a second quick press comes before the screen redraws.
    if (request.current?.kind === "generate") return;
    if (problem) { setError({ message: problem }); return; }
    setSearchText(""); load({ kind: "generate", nextFilters: filters, nextView: { ...FIRST_VIEW, pageSize: view.pageSize, group: view.group } });
  };
  const reset = () => { request.current?.abort(); request.current = null; setBusy(""); setFilters(defaultErpFilters(report, today)); setApplied(null); setData(null); setView(FIRST_VIEW); setSearchText(""); setError(null); setNotice(""); setFiltersOpen(true); };
  const show = (part) => load({ kind: "page", nextFilters: applied, nextView: { ...view, page: 1, ...part }, previous: data });
  // The server keeps the rows, so opening or closing a group only asks for the page to show.
  const toggleGroup = (key) => { if (!busy) show({ page: view.page, focusGroup: key, toggled: view.toggled.includes(key) ? view.toggled.filter((entry) => entry !== key) : [...view.toggled, key] }); };
  const refresh = () => load({ kind: "refresh", nextFilters: applied, nextView: view });
  const sort = (key) => show(view.sortKey !== key ? { sortKey: key, sortDirection: 1 } : view.sortDirection > 0 ? { sortKey: key, sortDirection: -1 } : { sortKey: "", sortDirection: 1 });

  // Search looks through the whole report, a moment after typing stops.
  const searchNow = useRef(null); searchNow.current = () => { if (applied && searchText.trim() !== view.search) show({ search: searchText.trim() }); };
  useEffect(() => { const timer = setTimeout(() => searchNow.current(), 350); return () => clearTimeout(timer); }, [searchText]);

  const isHidden = (column) => hiddenColumns[column.key] ?? Boolean(column.startHidden || column.unused);
  const columns = (data?.columns || []).filter((column) => !isHidden(column));
  const setColumn = (column, hide) => { const next = { ...hiddenColumns, [column.key]: hide }; setHiddenColumns(next); remember(`columns.${report.slug}`, next); };
  const resize = (next) => { setWidths(next); remember(`widths.${report.slug}`, next); };

  const summary = useMemo(() => {
    if (!applied) return [];
    return describeErpFilters(report, applied, nameOfLookup.current, today);
  }, [report, applied, today]);
  const edited = Boolean(applied) && !same(applied, filters);
  const save = async (format) => {
    if (busy) return;
    setBusy(format); setError(null);
    try {
      if (format === "excel") {
        const rows = await loadForExcel(report, applied, view, data); const { saveExcel } = await import("../salesReports/exporters.js");
        const sorted = data.columns.find((column) => column.key === view.sortKey);
        await saveExcel({ ...rows, report: { title: report.title }, columns, summary, search: view.search, filters: filePeriod(report, applied, today), groupBy: data.groupable ? (data.groupKey ? data.groupName : "None") : "", sortedBy: sorted ? `${sorted.label} (${view.sortDirection > 0 ? "ascending" : "descending"})` : "" });
        return;
      }
      const complete = await loadReport(report, applied, { ...view, page: 1, pageSize: "all", purpose: purposeOf(format) }, data);
      const { saveAs } = await import("../salesReports/exporters.js");
      await saveAs(format, { report, data: complete, columns, summary, search: view.search, filters: filePeriod(report, applied, today) });
    } catch (failure) { setError({ message: failure.message, title: "The file was not made." }); } finally { setBusy((now) => (now === format ? "" : now)); }
  };

  const saveSections = async (format) => {
    if (busy) return;
    setSectionsOpen(false); setBusy("sections"); setError(null);
    try { const { sections } = await loadGstr1Sections(applied); const { saveGstr1 } = await import("./gstr1Files.js"); await saveGstr1(format, { sections, filters: applied }); } catch (failure) { setError({ message: failure.message, title: "The file was not made." }); } finally { setBusy((now) => (now === "sections" ? "" : now)); }
  };

  const field = (name) => {
    const dated = ERP_DATES.includes(name); const label = `${ERP_LABELS[name]}${dated || report.required?.includes(name) || name === "expiryDays" ? " *" : ""}`;
    if (dated) return <label key={name} className="sr-field"><span>{label}</span><input type="date" value={filters[name]} max="9999-12-31" onChange={(event) => change(name, event.target.value)} /></label>;
    if (report.options[name]) return <label key={name} className="sr-field"><span>{label}</span><select value={filters[name]} onChange={(event) => change(name, event.target.value)}>{report.options[name].map((choice) => <option key={choice.value} value={choice.value}>{choice.label}</option>)}</select></label>;
    if (ERP_CHOICES.includes(name)) {
      const choices = lookups[name] || []; const shared = new Set(choices.map((entry) => entry.name).filter((entry, index, all) => all.indexOf(entry) !== index));
      return <label key={name} className="sr-field"><span>{label}</span><select value={filters[name]} onChange={(event) => change(name, event.target.value)}><option value="">{ERP_ALL[name]}</option>{choices.map((entry) => <option key={entry.code} value={entry.code}>{shared.has(entry.name) ? `${entry.name} (${entry.code})` : entry.name}</option>)}</select></label>;
    }
    const list = ERP_LISTS.includes(name);
    if (!list && name !== "accountCode" && name !== "productCode") return <label key={name} className="sr-field"><span>{label}</span><input type="text" inputMode={name === "chequeNo" ? "text" : "numeric"} maxLength={name === "chequeNo" ? 40 : 9} placeholder={ERP_ALL[name] || ""} value={filters[name]} onChange={(event) => change(name, event.target.value.trimStart())} /></label>;
    return (
      <div key={name} className={`sr-field${WIDE.includes(name) ? " is-wide" : ""}`}><span>{label}</span>
        <PickList searchable={name !== "salesmanCodes"} label={ERP_LABELS[name]} allLabel={ERP_ALL[name]} single={!list} value={filters[name]} onChange={(value) => change(name, value)} options={name === "partyCodes" ? allowedParties : lookups[name]} loading={lookupState === "loading"} error={lookupError} onRetry={() => setLookupTry((count) => count + 1)} />
      </div>
    );
  };

  const reconciliation = data && !view.search ? bridgeLines(data) : [];
  const pageButton = (label, Icon, page, disabled) => <button type="button" className="sr-button" disabled={disabled || Boolean(busy)} onClick={() => show({ page })} aria-label={`${label} page`}>{Icon && label === "Previous" && <Icon size={14} />}{label}{Icon && label === "Next" && <Icon size={14} />}</button>;

  return (
    <div className={`sr-workspace${maximized ? " is-maximized" : ""}`}>
      {listOpen && onSelectReport && (
        <nav className="sr-list" aria-label="Reports">
          <header><strong>Reports</strong><button type="button" aria-label="Hide report list" title="Hide report list" onClick={() => { setListOpen(false); remember("list", false); }}><ChevronLeft size={15} /></button></header>
          <div>
            {Object.entries(reportMenu).map(([category, names]) => (
              <section key={category}>
                <button type="button" className="sr-list-category" aria-expanded={openCategory === category} onClick={() => setOpenCategory(openCategory === category ? "" : category)}>{category}{openCategory === category ? <ChevronDown size={14} /> : <ChevronRight size={14} />}</button>
                {openCategory === category && names.map((name) => <button type="button" key={name} title={name} className={name === report.title ? "is-current" : ""} aria-current={name === report.title ? "page" : undefined} onClick={() => onSelectReport(name)}>{name}</button>)}
              </section>
            ))}
          </div>
        </nav>
      )}
      <div className="sr-main">
        <header className="sr-title">
          <button type="button" className="sr-icon" aria-label="Back to Dashboard" title="Back to Dashboard" onClick={onBack}><ArrowLeft size={16} /></button>
          {!listOpen && onSelectReport && <button type="button" className="sr-icon" aria-label="Show report list" title="Show report list" onClick={() => { setListOpen(true); remember("list", true); }}><PanelLeft size={16} /></button>}
          <BarChart3 size={18} className="sr-title-icon" /><h1>{report.title}</h1>
          <span className="sr-space" />
          {CHART.includes(report.slug) && <button type="button" className="sr-button" onClick={() => setChartOpen(true)}><Settings2 size={14} />Chart of Accounts Setup</button>}
          {!filtersOpen && <button type="button" className="sr-button" onClick={() => setFiltersOpen(true)}><SlidersHorizontal size={14} />Edit Filters</button>}
          <button type="button" className="sr-button" onClick={() => setMaximized(!maximized)}>{maximized ? <Minimize2 size={14} /> : <Maximize2 size={14} />}{maximized ? "Exit Maximized" : "Maximize"}</button>
        </header>

        <section className={`sr-criteria${filtersOpen ? " is-open" : ""}`} aria-label="Report criteria">
          <button type="button" className="sr-bar" aria-expanded={filtersOpen} onClick={() => setFiltersOpen(!filtersOpen)}>
            <strong>Report Criteria</strong>
            <span className="sr-summary" title={summary.map((entry) => `${entry.label}: ${entry.full}`).join("\n").slice(0, 1500)}>{!filtersOpen && summary.map((entry) => <span key={entry.name}>{entry.label}: <b>{entry.text}</b></span>)}</span>
            {filtersOpen ? <ChevronUp size={16} /> : <ChevronDown size={16} />}
          </button>
          {filtersOpen && (
            <form className="sr-form" onSubmit={generate}>
              <div className="sr-fields">{report.filters.map(field)}</div>
              <div className="sr-form-end">
                <p className={lookupState === "failed" ? "is-problem" : ""} role="status">{lookupState === "loading" ? "Loading lists…" : lookupState === "failed" ? <>{lookupError} <button type="button" className="sr-link" onClick={() => setLookupTry((count) => count + 1)}>Retry</button></> : notice}</p>
                <button type="button" className="sr-button" onClick={reset}><RotateCcw size={14} />Reset</button>
                <button type="submit" className="sr-button is-primary" disabled={busy === "generate"}>{busy === "generate" ? "Generating…" : "Generate Report"}</button>
              </div>
            </form>
          )}
        </section>

        {error && <div className="sr-message is-problem" role="alert"><AlertTriangle size={15} /><span>{error.title ? `${error.title} ` : ""}{error.message}{data && error.retry ? " The rows below are from the previous result." : ""}</span>{error.retry && <button type="button" className="sr-link" onClick={() => load(error.retry)}>Try again</button>}<button type="button" className="sr-icon" aria-label="Dismiss message" onClick={() => setError(null)}><X size={14} /></button></div>}
        {edited && <div className="sr-message" role="status"><AlertTriangle size={15} /><span>Filters have been changed. The rows below still show the previous filters until you generate again.</span><button type="button" className="sr-link" onClick={() => setFilters(applied)}>Undo changes</button></div>}
        {data?.bridge?.unexplained !== undefined && data.bridge.unexplainedCount > 0 && !data.partialBills && <div className="sr-message" role="status"><AlertTriangle size={15} /><span>{showNumber(data.bridge.unexplainedCount)} saved {data.bridge.unexplainedCount === 1 ? "bill has" : "bills have"} a total that differs from its own lines (net {showCell({ type: "money" }, data.bridge.unexplained)}): {data.bridge.unexplainedDocuments.join(", ")}{data.bridge.unexplainedCount > 10 ? "…" : ""}</span></div>}

        {data?.notices.map((message) => <div key={message} className="sr-message" role="status">{data.info ? <Info size={15} /> : <AlertTriangle size={15} />}<span>{message}</span></div>)}

        <section className="sr-results" aria-label="Report results" aria-busy={Boolean(busy)}>
          <div className="sr-tools">
            <strong>Report Results</strong>
            {data && <span className="sr-count">{showNumber(data.count)} {view.search ? `of ${showNumber(data.unfilteredCount)} ` : ""}{data.count === 1 ? "row" : "rows"}</span>}
            {data?.groupable && <label className="sr-group-by">Group By<select value={view.group} disabled={Boolean(busy)} onChange={(event) => show({ group: event.target.value, toggled: [], collapseAll: false })}><option value="report">{data.groupName}</option><option value="none">None</option></select></label>}
            {data?.groupable && data.groupKey && <>
              <button type="button" className="sr-button" aria-label="Expand All" title="Expand All: show the rows of every group" disabled={Boolean(busy) || !data.closedCount} onClick={() => show({ collapseAll: false, toggled: [] })}><UnfoldVertical size={14} /><span>Expand All</span></button>
              <button type="button" className="sr-button" aria-label="Collapse All" title="Collapse All: one line with its subtotal for every group" disabled={Boolean(busy) || data.closedCount === data.groupCount} onClick={() => show({ collapseAll: true, toggled: [] })}><FoldVertical size={14} /><span>Collapse All</span></button>
            </>}
            <span className="sr-space" />
            <label className="sr-search"><Search size={14} /><input type="search" disabled={!data} value={searchText} onChange={(event) => setSearchText(event.target.value)} placeholder="Search the whole report…" aria-label="Search the whole report" /></label>
            <div className="sr-menu-box" ref={columnsBox}>
              <button type="button" className="sr-button" disabled={!data} aria-expanded={columnsOpen} onClick={() => setColumnsOpen(!columnsOpen)}><Columns3 size={14} />Columns</button>
              {columnsOpen && data && (
                <div className="sr-menu"><div className="sr-menu-list">{data.columns.map((column) => <label key={column.key}><input type="checkbox" checked={!isHidden(column)} disabled={!isHidden(column) && columns.length === 1} onChange={(event) => setColumn(column, !event.target.checked)} />{column.label}{column.unused ? <small>no values</small> : null}</label>)}</div>
                  <button type="button" className="sr-link" onClick={() => { setHiddenColumns({}); remember(`columns.${report.slug}`, {}); resize({}); }}>Standard columns and widths</button></div>
              )}
            </div>
            <button type="button" className="sr-button" disabled={!data || Boolean(busy)} onClick={refresh} title="Read the records again with the same filters"><RefreshCw size={14} className={busy === "refresh" ? "is-turning" : ""} />Refresh</button>
            {[["excel", "Excel", FileSpreadsheet], ["csv", "CSV", FileText], ["pdf", "PDF", FileText], ["print", "Print", Printer]].map(([format, label, Icon]) => <button type="button" key={format} className={`sr-button is-${format}`} disabled={!data?.count || Boolean(busy) || !maySave(report.permissions, format)} onClick={() => save(format)} title={saveTitle(maySave(report.permissions, format), label, format)}>{busy === format ? <RefreshCw size={14} className="is-turning" /> : <Icon size={14} />}{label}</button>)}
            {report.slug === "gstr1" && <div className="sr-menu-box" ref={sectionsBox}>
              <button type="button" className="sr-button" disabled={!data || Boolean(busy) || !maySave(report.permissions, "excel")} aria-expanded={sectionsOpen} onClick={() => setSectionsOpen(!sectionsOpen)}>{busy === "sections" ? <RefreshCw size={14} className="is-turning" /> : <FileText size={14} />}All Sections</button>
              {sectionsOpen && <div className="sr-menu">{[["excel", "Excel, one sheet for each"], ["csv", "CSV files (ZIP)"], ["json", "JSON"]].map(([format, label]) => <button type="button" key={format} className="sr-link" onClick={() => saveSections(format)}>{label}</button>)}</div>}
            </div>}
          </div>
          <div className="sr-surface">
            {busy && <div className="sr-progress" role="progressbar" aria-label="Working" />}
            {data?.count ? <ReportGrid key={`${data.generatedAt}|${view.page}|${view.pageSize}|${view.group}|${view.collapseAll}`} onToggle={toggleGroup} focusGroup={data.focusGroup} data={data} columns={columns} view={view} onSort={sort} widths={widths} onWidths={resize} searching={Boolean(view.search)} />
              : <div className="sr-empty">{busy === "generate" ? <><b>Generating the report…</b><span>Reading the saved records.</span></> : data ? <><b>{view.search ? "No row matches the search" : "No records found for these filters"}</b><span>{view.search ? "Clear the search to see the whole report." : report.filters.length ? "Change the filters and generate again." : "There is nothing to list."}</span></> : <><b>No report generated yet</b><span>{report.filters.length ? "Choose the filters above and press Generate Report." : "Press Generate Report."}</span></>}</div>}
          </div>
          <footer className="sr-pages">
            {data?.closedCount ? <span>{data.groupName} {showNumber(data.groupStart + 1)} to {showNumber(data.groupStart + data.groups.length)} of {showNumber(data.groupCount)} ({showNumber(data.count)} rows)</span> : data ? <span>Showing {showNumber(data.count ? data.start + 1 : 0)} to {showNumber(data.start + data.rows.length)} of {showNumber(data.count)} rows<em> | Generated {new Date(data.generatedAt).toLocaleString("en-IN")}</em></span> : <span>No rows</span>}
            {reconciliation.length > 0 && data.lineLevel && (
              <div className="sr-menu-box" ref={bridgeBox}><button type="button" className="sr-link" aria-expanded={bridgeOpen} onClick={() => setBridgeOpen(!bridgeOpen)}>Tally with invoice total</button>
                {bridgeOpen && <div className="sr-menu is-up"><table><tbody>{reconciliation.map(([label, amount]) => <tr key={label}><td>{label}</td><td>{showCell({ type: "money" }, amount)}</td></tr>)}</tbody></table></div>}
              </div>
            )}
            <span className="sr-space" />
            <label>Rows per page<select value={view.pageSize} disabled={!data || Boolean(busy)} onChange={(event) => show({ pageSize: Number(event.target.value) })}>{[25, 50, 100, 200, 250].map((size) => <option key={size}>{size}</option>)}</select></label>
            {pageButton("First", null, 1, !data || data.page <= 1)}{pageButton("Previous", ChevronLeft, view.page - 1, !data || data.page <= 1)}
            <span>Page {showNumber(data?.page || 1)} of {showNumber(data?.pages || 1)}</span>
            {pageButton("Next", ChevronRight, view.page + 1, !data || data.page >= data.pages)}{pageButton("Last", null, data?.pages || 1, !data || data.page >= data.pages)}
          </footer>
        </section>
      </div>
      {chartOpen && <ChartOfAccountsSetup onClose={() => setChartOpen(false)} />}
    </div>
  );
}
