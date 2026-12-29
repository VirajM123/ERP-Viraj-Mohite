import { API_URL } from "../../api/config";
import { secureFetch } from "../../SecuritySetup";

const ask = async (path, { asBytes, ...options } = {}) => {
  let response;
  try { response = await secureFetch(`${API_URL}/reports/erp/${path}`, { ...options, callerShowsDenied: true }); } catch (error) {
    if (error.name === "AbortError") throw error;
    throw new Error("The server could not be reached. Check the connection and try again.");
  }
  if (asBytes && response.ok) return response.arrayBuffer();
  const body = await response.json().catch(() => null);
  if (!response.ok || !body?.success) throw new Error(body?.message || "The report could not be loaded. Try again.");
  return body;
};
const post = (path, body, options) => ask(path, { ...options, method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });

export const loadLookups = async (report, companyCode, signal) => (await ask(`${report.slug}/lookup?${new URLSearchParams({ companyCode: companyCode || "" })}`, { signal })).lookups;
/** previous: the last answer. Passing it pages the same result instead of making a new one. */
export const loadReport = async (report, filters, view, previous, signal) => {
  const answer = await post(`${report.slug}/search`, { ...view, filters, snapshot: previous?.generatedAt || "" }, { signal });
  return { ...answer, rows: answer.rows.map((values) => Object.fromEntries(answer.keys.map((key, index) => [key, values[index]]))) };
};
/** Every row as the server sent it, for the Excel worker. */
export const loadForExcel = async (report, filters, view, previous) => ({ bytes: await post(`${report.slug}/search`, { ...view, page: 1, pageSize: "all", purpose: "export", filters, snapshot: previous?.generatedAt || "" }, { asBytes: true }) });
export const loadGstr1Sections = (filters) => post("gstr1/sections", { filters });
