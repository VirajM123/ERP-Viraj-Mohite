import { isTotalled } from "../../../shared/salesReportTable.js";
import { bridgeLines, showNumber } from "./format.js";

/** The column that carries the words "Subtotal" and "TOTAL": the name kept in view on the screen. */
export const labelColumn = (columns) => Math.max(columns.findIndex((column) => column.pin), Math.min(1, columns.length - 1));

/** Every line of a file in order: group headings, rows, subtotals and the grand total. */
export function* exportLines({ data, columns, search }) {
  const label = labelColumn(columns);
  const totals = (kind, values, text) => ({ kind, values: columns.map((column, index) => (index === label ? text : isTotalled(column) ? values[column.key] : null)) });
  // The server sends rows as lists of values; the screen turns them into objects.
  const place = Array.isArray(data.rows[0]) ? new Map(data.keys.map((key, index) => [key, index])) : null;
  const read = place ? (row, key) => row[place.get(key)] : (row, key) => row[key];
  const groups = new Map((data.groups || []).map((group) => [group.key, group]));
  let open = null;
  for (const row of data.rows) {
    const group = data.groupKey ? groups.get(read(row, data.groupKey)) : null;
    if (group !== open) {
      if (open) yield totals("subtotal", open.totals, `Subtotal: ${open.label}`);
      if (group) yield { kind: "group", text: `${group.label}  (${showNumber(group.count)} ${group.count === 1 ? "row" : "rows"})` };
      open = group;
    }
    yield { kind: "row", values: columns.map((column) => read(row, column.key) ?? null) };
  }
  if (open) yield totals("subtotal", open.totals, `Subtotal: ${open.label}`);
  yield totals("total", data.totals, search ? "TOTAL of rows found" : "TOTAL");
}

/** The lines every output is made from, so that all of them carry the same figures. */
export const exportLayout = (context) => {
  const { report, data, columns, summary, search } = context;
  return {
    title: report.title, firm: data.firmName || "", columns, lines: [...exportLines(context)], reconciliation: search ? [] : bridgeLines(data),
    about: [...summary.map(({ label: name, full }) => `${name}: ${full}`), ...(search ? [`Search: ${search}`] : []), `Rows: ${showNumber(data.count)}`, `Generated: ${new Date(data.generatedAt).toLocaleString("en-IN")}`],
  };
};
