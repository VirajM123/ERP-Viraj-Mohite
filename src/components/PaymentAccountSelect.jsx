import React, { useEffect, useRef, useState } from "react";
import { secureFetch } from "../SecuritySetup";
import { API_URL } from "../api/config";

// Live Account Master search for Payment and Contra. The caller stores the account code;
// text that was typed but not selected is never treated as an account.
export default function PaymentAccountSelect({ purpose, name, label, code, accountName, placeholder, disabled, onSelect, endpoint = "/transaction/payment/accounts" }) {
  const [query, setQuery] = useState(null);
  const [rows, setRows] = useState([]);
  const [status, setStatus] = useState("idle");
  const [active, setActive] = useState(0);
  const [open, setOpen] = useState(false);
  const listRef = useRef(null);
  const listId = `${name}-options`;

  useEffect(() => {
    if (!open) return undefined;
    // Ignores the answer to an earlier search that arrives after a later one.
    let stale = false;
    setStatus("loading");
    const timer = setTimeout(async () => {
      try {
        const params = new URLSearchParams({ purpose, search: (query || "").trim() });
        const response = await secureFetch(`${API_URL}${endpoint}?${params}`);
        const result = await response.json();
        if (!response.ok || result.success === false) throw new Error(result.message);
        if (stale) return;
        setRows(result.data || []);
        setActive(0);
        setStatus("ready");
      } catch {
        if (stale) return;
        setRows([]);
        setStatus("error");
      }
    }, query ? 200 : 0);
    return () => { stale = true; clearTimeout(timer); };
  }, [open, query, purpose, endpoint]);

  useEffect(() => {
    if (open) listRef.current?.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: "nearest" });
  }, [active, open]);

  const close = () => { setOpen(false); setQuery(null); };
  const choose = (account) => { onSelect(account); close(); };

  return (
    <>
      <input
        type="text"
        name={name}
        role="combobox"
        aria-label={label}
        aria-autocomplete="list"
        aria-expanded={open}
        aria-controls={open ? listId : undefined}
        autoComplete="off"
        placeholder={placeholder}
        disabled={disabled}
        title={code ? `${accountName} (${code})` : undefined}
        value={query ?? accountName ?? ""}
        onFocus={(event) => { event.target.select(); setOpen(true); }}
        onClick={() => setOpen(true)}
        onChange={(event) => {
          setQuery(event.target.value);
          setOpen(true);
          if (code) onSelect(null);
        }}
        onKeyDown={(event) => {
          if (event.key === "ArrowDown" || event.key === "ArrowUp") {
            event.preventDefault();
            if (!open) { setOpen(true); return; }
            const count = rows.length || 1;
            setActive((index) => (index + (event.key === "ArrowDown" ? 1 : -1) + count) % count);
          } else if (event.key === "Enter" && open) {
            event.preventDefault();
            if (status === "ready" && rows[active]) choose(rows[active]);
          } else if (event.key === "Escape" && open) {
            // The app closes the whole form on an Escape nobody has handled.
            event.preventDefault();
            close();
          }
        }}
        onBlur={close}
      />
      {open && (
        <div className="receipt-party-dropdown" id={listId} role="listbox" aria-label={label} ref={listRef}>
          {status === "ready" && rows.map((account, index) => (
            <button
              type="button"
              role="option"
              tabIndex={-1}
              key={account.accountCode}
              aria-selected={index === active}
              className={`receipt-party-option ${index === active ? "active" : ""}`}
              onMouseEnter={() => setActive(index)}
              onMouseDown={(event) => { event.preventDefault(); choose(account); }}
            >
              <strong>{account.accountName}</strong>
              <span>{account.accountCode} · {account.accountGroup}</span>
            </button>
          ))}
          {!(status === "ready" && rows.length) && (
            <div className="receipt-party-empty" role="status">
              {status === "error" ? "Accounts could not be loaded. Please try again."
                : status === "ready" ? "No matching active account" : "Searching..."}
            </div>
          )}
        </div>
      )}
    </>
  );
}
