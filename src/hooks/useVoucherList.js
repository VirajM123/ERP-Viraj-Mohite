import { useCallback, useEffect, useRef, useState } from "react";
import { secureFetch } from "../SecuritySetup";
import { API_URL } from "../api/config";

const EMPTY = { data: [], summary: {}, pagination: { currentPage: 1, totalPages: 1, totalRecords: 0, startRecord: 0, endRecord: 0 } };
const queryOf = (values) => new URLSearchParams(Object.entries(values).filter(([, value]) => String(value ?? "").trim()));

export async function readVoucherPage(path, values, signal) {
  const response = await secureFetch(`${API_URL}${path}?${queryOf(values)}`, { signal, cache: "no-store" });
  const result = await response.json().catch(() => ({}));
  if (!response.ok || result.success === false) throw new Error(result.message || "The list could not be loaded. If the ERP was just updated, restart the ERP server.");
  return result;
}

/** Every row of a list for the given filters, page by page. */
export async function readAllVouchers(path, values) {
  const rows = [];
  for (let page = 1, pages = 1; page <= pages; page += 1) {
    const result = await readVoucherPage(path, { ...values, page, limit: 500 });
    rows.push(...(result.data || result.records || []));
    pages = Number(result.pagination?.totalPages) || 1;
  }
  return rows;
}

/** One page of a voucher list; the server searches, filters, totals and pages. */
export function useVoucherList({ path, open, page, limit, search, filters }) {
  const [list, setList] = useState({ ...EMPTY, status: "idle", error: "" });
  const [refresh, setRefresh] = useState(0);
  const [wanted, setWanted] = useState(search);
  const latest = useRef(0);
  const values = JSON.stringify({ ...filters, search: wanted, page, limit });
  useEffect(() => {
    const timer = setTimeout(() => setWanted(search), 300);
    return () => clearTimeout(timer);
  }, [search]);
  useEffect(() => {
    if (!open) return undefined;
    const request = ++latest.current, controller = new AbortController();
    setList((previous) => ({ ...previous, status: "loading", error: "" }));
    readVoucherPage(path, JSON.parse(values), controller.signal)
      .then((result) => { if (request === latest.current) setList({ data: result.data || [], summary: result.summary || {}, pagination: { ...EMPTY.pagination, ...result.pagination }, status: "ready", error: "" }); })
      .catch((error) => {
        if (error.name === "AbortError" || request !== latest.current) return;
        setList({ ...EMPTY, status: "error", error: error instanceof TypeError ? "The server could not be reached. Check the connection and try again." : error.message });
      });
    return () => controller.abort();
  }, [path, open, values, refresh]);
  return { ...list, reload: useCallback(() => setRefresh((count) => count + 1), []) };
}
