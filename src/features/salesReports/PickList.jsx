import React, { useEffect, useMemo, useRef, useState } from "react";
import { ChevronDown, Search, X } from "lucide-react";

const SHOWN = 100;
const CHIPS = 2;

// Smallest width of the open list, and the space its search and buttons take.
const WIDTH = 290;
const GAP = 8;

/** Where the open list fits: on the side of the field, and above or below it, that has room. */
const placeFor = (field, headroom) => {
  const { left, right, top, bottom, width } = field.getBoundingClientRect();
  const menu = Math.max(width, WIDTH); const below = window.innerHeight - bottom - GAP - headroom; const above = top - GAP - headroom;
  const up = below < 150 && above > below;
  return { left: left + menu > window.innerWidth - GAP && right - menu >= 0, up, height: Math.max(90, Math.min(232, up ? above : below)) };
};

/** List to choose from. `value` is an array of codes, or one code when `single`. Short lists need no search. */
export default function PickList({ searchable = true, label, allLabel, options = [], value, onChange, single = false, loading = false, error = "", onRetry, disabled = false }) {
  const [open, setOpen] = useState(false);
  const [search, setSearch] = useState("");
  const [place, setPlace] = useState({ height: 232 });
  const box = useRef(null);
  const chosen = useMemo(() => new Set(single ? [value].filter(Boolean) : value), [single, value]);
  const byCode = useMemo(() => new Map(options.map((option) => [option.code, option])), [options]);
  const matching = useMemo(() => { const text = search.trim().toLowerCase(); return text ? options.filter((option) => `${option.name} ${option.code}`.toLowerCase().includes(text)) : options; }, [options, search]);

  useEffect(() => {
    if (!open) return undefined;
    const outside = (event) => { if (!box.current?.contains(event.target)) setOpen(false); };
    const resized = () => setOpen(false);
    document.addEventListener("mousedown", outside); window.addEventListener("resize", resized);
    // Focus must not scroll the page sideways to reach the list.
    box.current.querySelector(searchable ? ".sr-pick-search input" : ".sr-pick-options button")?.focus({ preventScroll: true });
    return () => { document.removeEventListener("mousedown", outside); window.removeEventListener("resize", resized); };
  }, [open, searchable]);
  // The place is worked out before the list is drawn, so it never appears outside the window first.
  const toggle = () => { if (!open) setPlace(placeFor(box.current, (searchable ? 44 : 0) + (single ? 0 : 36) + 12)); setOpen(!open); setSearch(""); };
  const move = (event) => {
    if (!open || !["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key) || (event.target.tagName === "INPUT" && !event.key.startsWith("Arrow"))) return;
    const items = [...box.current.querySelectorAll(".sr-pick-options > button")]; if (!items.length) return;
    event.preventDefault(); const now = items.indexOf(document.activeElement);
    items[{ Home: 0, End: items.length - 1, ArrowDown: Math.min(items.length - 1, now + 1), ArrowUp: Math.max(0, now - 1) }[event.key]].focus();
  };

  const close = () => { setOpen(false); box.current?.querySelector(".sr-pick-open")?.focus(); };
  const pick = (code) => {
    if (single) { onChange(code); close(); return; }
    onChange(chosen.has(code) ? value.filter((entry) => entry !== code) : [...value, code]);
  };
  const nameOf = (code) => byCode.get(code)?.name || code;
  const chips = single ? [] : value.slice(0, CHIPS);

  return (
    <div className="sr-pick" ref={box} onKeyDown={(event) => { if (event.key === "Escape" && open) { event.stopPropagation(); close(); } else move(event); }}>
      <div className={`sr-pick-control${open ? " is-open" : ""}${disabled ? " is-disabled" : ""}`}>
        {chips.map((code) => (
          <span className="sr-chip" key={code} title={`${nameOf(code)} (${code})`}>
            <span>{nameOf(code)}</span>
            <button type="button" aria-label={`Remove ${nameOf(code)}`} onClick={() => pick(code)}><X size={11} /></button>
          </span>
        ))}
        <button type="button" className="sr-pick-open" aria-haspopup="listbox" aria-expanded={open} aria-label={label} disabled={disabled} onClick={toggle}>
          <span title={single && value ? nameOf(value) : undefined}>{chosen.size === 0 ? allLabel : single ? nameOf(value) : value.length > CHIPS ? `+${value.length - CHIPS} more` : ""}</span>
          <ChevronDown size={15} />
        </button>
      </div>
      {open && (
        <div className={`sr-pick-menu${place.left ? " is-left" : ""}${place.up ? " is-up" : ""}`}>
          {searchable && <label className="sr-pick-search"><Search size={14} /><input value={search} onChange={(event) => setSearch(event.target.value)} placeholder="Type name or code" aria-label={`Search ${label}`} /></label>}
          {!single && (
            <div className="sr-pick-actions">
              <button type="button" disabled={!matching.length} onClick={() => onChange([...new Set([...value, ...matching.map((option) => option.code)])])}>{search.trim() ? `Select ${matching.length} found` : "Select All"}</button>
              <button type="button" disabled={!value.length} onClick={() => onChange([])}>Clear All</button>
              <span>{value.length ? `${value.length} selected` : allLabel}</span>
            </div>
          )}
          <div className="sr-pick-options" style={{ maxHeight: place.height }} role="listbox" aria-label={label} aria-multiselectable={!single}>
            {single && !search.trim() && <button type="button" role="option" aria-selected={!value} className={value ? "" : "is-chosen"} onClick={() => pick("")}>{allLabel}</button>}
            {(searchable ? matching.slice(0, SHOWN) : matching).map((option) => (
              <button type="button" role="option" key={option.code} aria-selected={chosen.has(option.code)} className={chosen.has(option.code) ? "is-chosen" : ""} onClick={() => pick(option.code)} title={option.name}>
                {!single && <input type="checkbox" tabIndex={-1} readOnly checked={chosen.has(option.code)} />}
                <span>{option.name}</span>{option.code !== option.name && <small>{option.code}</small>}
              </button>
            ))}
            {!matching.length && <p>{loading ? "Loading…" : error ? <>{error} <button type="button" className="sr-link" onClick={onRetry}>Retry</button></> : "Nothing found"}</p>}
            {searchable && matching.length > SHOWN && <p>Showing {SHOWN} of {matching.length}. Type to find more.</p>}
          </div>
        </div>
      )}
    </div>
  );
}
